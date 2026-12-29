// Reads the brain (syed975/ninety9-brain checkout) and builds the Office snapshot (0025):
// Zuhayr's tasks, Claude's tasks, decisions waiting, open handoffs, each chat's last log line,
// the "Needs Zuhayr" queue and a CrewHub links summary. Read-only: nothing here writes files.
// Used by scripts/brain-sync.mjs; tested by tests/brain/snapshot_test.ts (deno).
//
// Where each part comes from (brain paths):
//   decisions     .tools/dash_inputs.json → decisions  (the Command Center ADM rows; options split on " · "),
//                 only those still open in Today.md "## Decisions waiting" when it has that section (0071)
//   tasks         .tools/dash_inputs.json → tasks, if Chief of Staff adds them (owner "Syed"/"Zuhayr" or "Claude").
//                 Always also: open Handoffs/ to Syed/Zuhayr and unticked "Needs Zuhayr" items (Zuhayr's);
//                 open handoffs to chats due today or earlier (Claude's, read-only).
//   handoffs      Handoffs/*.md front matter (to, from, status, due); done, closed and superseded are left out
//   chats         Roles.md table + newest "## <Role>, <time>" section in Logs/YYYY-MM-DD.md + dash_inputs team
//   needs         Systems/CrewHub App/Needs Zuhayr.md, lines "- [ ] ..."
//   links         .tools/crewhub-links.json (counts and names only)
//   focus         Sales/Zuhayr focus list.md (F72, 0086): the only asks on Zuhayr's Home, max 5
//   decided       Logs/<today>.md + yesterday's: lines where an agent decided something, last 48 h (F72)
//   cc            Command in Slate parts (0034): retainers, channels, savings, Claude's board,
//                 weather, brain map. See scripts/brain-command.mjs.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { commandParts, isClosed, validateCommand } from './brain-command.mjs';
import { decidedFrom, focusFrom, FOCUS_FILE, validateFocus } from './brain-focus.mjs';

export const TZ = 'America/Chicago';
const ZUHAYR = /^(syed|zuhayr)$/i;

const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
/** YYYY-MM-DD in Central for a Date. */
export const centralDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);

/** Markdown to plain text: [[Roles/X|Y]] → Y, **b** → b, `c` → c, [t](u) → t. */
export function plainMd(s) {
  return String(s ?? '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, (_, p) => p.split('/').pop())
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

async function readText(path) { try { return await readFile(path, 'utf8'); } catch { return null; } }
async function readJson(path) { const t = await readText(path); try { return t ? JSON.parse(t) : null; } catch { return null; } }
async function list(dir) { try { return (await readdir(dir)).sort(); } catch { return []; } }

/** "---\nk: v\n---\n" front matter → { k: v }, plus the body after it. */
export function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fm: {}, body: text };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) fm[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  return { fm, body: text.slice(m[0].length) };
}

// ---------------------------------------------------------------- handoffs

export async function readHandoffs(brain, today) {
  const out = [];
  for (const name of await list(join(brain, 'Handoffs'))) {
    if (!name.endsWith('.md')) continue;
    const text = await readText(join(brain, 'Handoffs', name));
    if (text == null) continue;
    const { fm, body } = frontMatter(text);
    const status = (fm.status || 'open').toLowerCase();
    if (isClosed(status)) continue; // done, closed (handoff_sweep), superseded: not open work

    const file = name.slice(0, -3);
    const h1 = /^# (.+)$/m.exec(body);
    const opened = /^\d{4}-\d{2}-\d{2}/.test(file) ? file.slice(0, 10) : null;
    const due = /^\d{4}-\d{2}-\d{2}$/.test(fm.due || '') ? fm.due : null;
    out.push({
      key: 'handoff:' + file,
      file,
      title: cut(plainMd(h1 ? h1[1] : file.replace(/^\d{4}-\d{2}-\d{2} /, '')), 200),
      to: fm.to || '',
      from: fm.from || '',
      status,
      due,
      opened,
      overdue: Boolean(due && due < today),
    });
  }
  // Overdue first, then by due date (no date last), then newest opened.
  return out.sort((a, b) => (a.due || '9999') .localeCompare(b.due || '9999') || (b.opened || '').localeCompare(a.opened || ''));
}

// ---------------------------------------------------------------- decisions (ADM)

/** "Release them · Add second shooter ($75/hr)" → [{label, hint}]. "Answer in chat" → no buttons. */
export function splitOptions(text) {
  const raw = String(text ?? '').trim();
  if (!raw || /^answer in chat$/i.test(raw)) return [];
  return raw.split(/\s+·\s+/).map((o) => {
    const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(o);
    return m && m[1] ? { label: m[1].trim(), hint: m[2].trim() } : { label: o.trim(), hint: null };
  }).filter((o) => o.label);
}

/**
 * Today.md "## Decisions waiting ..." → the open items as plain text: numbered or bulleted lines,
 * not struck through (~~...~~) or ticked. null when Today.md has no such section.
 * @param {string | null | undefined} text
 * @returns {string[] | null}
 */
export function todayDecisions(text) {
  if (!text) return null;
  const lines = String(text).split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s+Decisions\b/i.test(l));
  if (at < 0) return null;
  const out = [];
  for (let j = at + 1; j < lines.length && !/^#{1,2}\s/.test(lines[j]); j++) {
    const m = /^\s*(?:\d+[.)]|[-*])\s+(.+)$/.exec(lines[j]);
    if (!m) continue;
    const raw = m[1].trim();
    if (/^~~/.test(raw) || /^\[x\]/i.test(raw)) continue; // closed
    const t = plainMd(raw.replace(/~~[^~]*~~/g, '').replace(/^\[ \]\s*/, ''));
    if (t) out.push(t);
  }
  return out;
}

const STOP = new Set(['with', 'that', 'this', 'from', 'what', 'they', 'them', 'then', 'their', 'there', 'should', 'still',
  'need', 'needs', 'have', 'will', 'were', 'been', 'into', 'about', 'each', 'only', 'also', 'confirm']);
/** The words two lines are compared on: 4+ letters or anything with a digit, lowercased. */
function words(s) {
  return new Set((plainMd(s).toLowerCase().match(/[a-z0-9$][a-z0-9$,/.'-]*/g) ?? [])
    .map((w) => w.replace(/[.,'-]+$/, ''))
    .filter((w) => (w.length >= 4 || (/\d/.test(w) && w.length >= 2)) && !STOP.has(w)));
}
/** Same decision? At least 2 shared words, and 40% of the shorter one's words. */
export function sameDecision(a, b) {
  const A = words(a); const B = words(b);
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n >= 2 && n / Math.max(1, Math.min(A.size, B.size)) >= 0.4;
}

/**
 * The Command Center decisions (dash_inputs.json), kept in step with Today.md (F60, 0071): when
 * Today.md has a Decisions section it is the list of what's still open. A dash_inputs row that no
 * open Today item matches is closed and left out; an open Today item no row matches comes in as
 * its own decision (answer in chat). Without the section, every dash_inputs row as before.
 * @param {any} inputs
 * @param {string | null} [todayText]
 */
export function decisionsFrom(inputs, todayText = null) {
  const all = dashDecisions(inputs);
  const live = todayDecisions(todayText);
  if (live === null) return all;
  const kept = all.filter((d) => live.some((t) => sameDecision(d.text, t)));
  const extra = live
    .filter((t) => !kept.some((d) => sameDecision(d.text, t)))
    .map((t, i) => ({ key: 't-' + hash(t), rank: 100 + i, text: cut(t, 400), dollars: 0, options: [], answer_in_chat: true }));
  return [...kept, ...extra].sort((a, b) => a.rank - b.rank);
}

function dashDecisions(inputs) {
  const rows = Array.isArray(inputs?.decisions) ? inputs.decisions : [];
  return rows
    .filter((d) => d && typeof d.decision === 'string' && (!d.owner || ZUHAYR.test(String(d.owner))))
    .map((d, i) => {
      const options = splitOptions(d.options);
      return {
        key: d.id ? String(d.id) : 'd-' + hash(d.decision),
        rank: Number.isFinite(Number(d.rank)) ? Number(d.rank) : i + 1,
        text: cut(plainMd(d.decision), 400),
        dollars: Number.isFinite(Number(d.dollars)) ? Number(d.dollars) : 0,
        options,
        answer_in_chat: options.length === 0,
      };
    })
    .sort((a, b) => a.rank - b.rank);
}

// ---------------------------------------------------------------- tasks

export function needsFrom(text) {
  if (!text) return [];
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[-*] \[ \] (.+)$/.exec(line);
    if (!m) continue;
    const bold = /^\*\*(.+?)\*\*[:.]?\s*(.*)$/.exec(m[1].trim());
    const title = plainMd(bold ? bold[1] : m[1]).replace(/[:.]$/, '');
    out.push({ key: 'needs:' + hash(title), title: cut(title, 200), detail: bold ? cut(plainMd(bold[2]), 500) : null });
  }
  return out;
}

function inputTasks(inputs, who) {
  const rows = Array.isArray(inputs?.tasks) ? inputs.tasks : [];
  return rows
    .filter((t) => t && t.title && (t.status || 'todo') !== 'done')
    .filter((t) => (who === 'zuhayr' ? ZUHAYR.test(String(t.owner || '')) : /^claude$/i.test(String(t.owner || ''))))
    .map((t) => ({
      key: 'task:' + (t.id ? String(t.id) : hash(String(t.title))),
      title: cut(plainMd(t.title), 200),
      source: 'Tasks',
      due: /^\d{4}-\d{2}-\d{2}$/.test(t.when || '') ? t.when : null,
      detail: t.why ? cut(plainMd(t.why), 300) : null,
      pri: Number(t.pri) || 3,
      owner: who === 'claude' ? 'Claude' : 'Zuhayr',
      link: /^https:\/\//.test(t.link || '') ? t.link : null,
    }));
}

// ---------------------------------------------------------------- chats

/** Roles.md table rows: | Claude chat | Role | Card |. Role "(main)" etc. is dropped from the id. */
export function rolesFrom(text) {
  if (!text) return [];
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2 || /^-+$/.test(cells[0]) || /^claude chat$/i.test(cells[0])) continue;
    const roleFull = plainMd(cells[1]);
    const role = roleFull.replace(/\s*\(.*\)\s*$/, '').trim();
    const note = /\(([^)]*)\)\s*$/.exec(roleFull)?.[1] ?? null;
    if (!role) continue;
    out.push({ chat: cells[0] && cells[0] !== '—' ? plainMd(cells[0]) : null, role, note });
  }
  return out;
}

/** "3:59 AM" on "2026-12-10" (Central) → ISO with the right offset. */
export function centralIso(day, time) {
  const m = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(time.trim());
  if (!m) return null;
  let hr = Number(m[1]) % 12;
  if (/pm/i.test(m[3])) hr += 12;
  const guess = new Date(`${day}T${String(hr).padStart(2, '0')}:${m[2]}:00Z`);
  const off = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' })
    .formatToParts(guess).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-06:00';
  const o = /GMT([+-]\d{2}):?(\d{2})?/.exec(off);
  return `${day}T${String(hr).padStart(2, '0')}:${m[2]}:00${o ? `${o[1]}:${o[2] ?? '00'}` : '-06:00'}`;
}

/** Newest log section per role from the last 3 daily logs. Header: "## <Role>[ (x)], <h:mm AM>[ (topic)]". */
/** @param {string[] | null} [days] only these Logs/<day>.md files (0056 team last-log uses today and yesterday). */
export async function lastLogs(brain, days = null) {
  const files = (await list(join(brain, 'Logs'))).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f) && (!days || days.includes(f.slice(0, 10)))).slice(-3);
  const best = {};
  for (const f of files) {
    const day = f.slice(0, 10);
    const lines = ((await readText(join(brain, 'Logs', f))) ?? '').split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = /^## (.+?)(?: \([^)]*\))?, (\d{1,2}:\d{2}\s*[AP]M)\b(.*)$/i.exec(line);
      if (!m) return;
      const at = centralIso(day, m[2]);
      if (!at) return;
      let text = '';
      let label = '';
      for (let j = i + 1; j < lines.length && !lines[j].startsWith('## '); j++) {
        const t = plainMd(lines[j].replace(/^\s*[-*]\s+/, ''));
        // Skip the "Chat: [[Roles/x]]" line every section starts with; a bare "Did" heading
        // joins the line under it ("Did: ...").
        if (!t || /^chat\b/i.test(t)) continue;
        if (/^[A-Za-z ]{1,20}:?$/.test(t)) { label = t.replace(/:$/, ''); continue; }
        text = label ? `${label}: ${t}` : t;
        break;
      }
      const role = m[1].trim();
      const topic = plainMd(m[3].replace(/^\s*\(|\)\s*$/g, ''));
      if (!best[role] || best[role].at < at) best[role] = { at, line: cut(text || topic || 'Logged', 240) };
    });
  }
  // The CrewHub App Builder logs in its own progress file, newest first: "## 2026-12-10 6:20 AM — topic".
  const prog = (await readText(join(brain, 'Systems', 'CrewHub App', 'Progress.md'))) ?? '';
  const pm = /^## (\d{4}-\d{2}-\d{2}) (\d{1,2}:\d{2}\s*[AP]M)\s*[—–-]\s*(.+)$/im.exec(prog);
  const pat = pm && centralIso(pm[1], pm[2]);
  if (pat && (!best['CrewHub App Builder'] || best['CrewHub App Builder'].at < pat)) {
    best['CrewHub App Builder'] = { at: pat, line: cut(plainMd(pm[3]), 240) };
  }
  return best;
}

// ---------------------------------------------------------------- the snapshot

export async function buildSnapshot(brain, now = new Date()) {
  const today = centralDay(now);
  const inputs = (await readJson(join(brain, '.tools', 'dash_inputs.json'))) ?? {};
  const handoffs = await readHandoffs(brain, today);
  const needs = needsFrom(await readText(join(brain, 'Systems', 'CrewHub App', 'Needs Zuhayr.md')));
  const roles = rolesFrom(await readText(join(brain, 'Roles.md')));
  const logs = await lastLogs(brain);
  const team = Array.isArray(inputs.team) ? inputs.team : [];
  const links = await readJson(join(brain, '.tools', 'crewhub-links.json'));

  const toZuhayr = handoffs.filter((x) => ZUHAYR.test(x.to) || /waiting on (zuhayr|syed)/i.test(x.status));
  const zuhayr = [
    ...inputTasks(inputs, 'zuhayr'),
    ...toZuhayr.map((x) => ({ key: x.key, title: x.title, source: 'Handoff', due: x.due, detail: x.from ? `From ${x.from}` : null, pri: x.overdue ? 1 : 2, owner: 'Zuhayr', link: null })),
    ...needs.map((n) => ({ key: n.key, title: n.title, source: 'CrewHub', due: null, detail: n.detail, pri: 2, owner: 'Zuhayr', link: null })),
  ];
  const claudeTasks = inputTasks(inputs, 'claude');
  const claude = claudeTasks.length ? claudeTasks : handoffs
    .filter((x) => !toZuhayr.includes(x) && x.due && x.due <= today)
    .slice(0, 40)
    .map((x) => ({ key: x.key, title: x.title, source: 'Handoff', due: x.due, detail: x.to ? `${x.to}${x.from ? ' (from ' + x.from + ')' : ''}` : null, pri: x.overdue ? 1 : 2, owner: x.to || 'Claude', link: null }));

  const seen = new Set();
  const chats = roles.map((r) => {
    seen.add(r.role);
    const log = logs[r.role] ?? null;
    const t = team.find((x) => String(x.chat || '').toLowerCase() === r.role.toLowerCase());
    return { role: r.role, chat: r.chat, note: r.note, last_at: log?.at ?? t?.last_log ?? null, last_line: log?.line ?? null, status: t?.status ?? null };
  });
  // Chats that log but aren't in Roles.md yet still show.
  for (const [role, log] of Object.entries(logs)) {
    if (!seen.has(role)) chats.push({ role, chat: null, note: null, last_at: log.at, last_line: log.line, status: null });
  }

  const people = Array.isArray(links?.people) ? links.people : [];
  return {
    version: 1,
    built_at: now.toISOString(),
    today,
    dash_as_of: typeof inputs.as_of === 'string' ? inputs.as_of : null,
    tasks: { zuhayr: uniq(zuhayr), claude: uniq(claude) },
    decisions: decisionsFrom(inputs, await readText(join(brain, 'Today.md'))),
    handoffs,
    chats,
    needs,
    links: {
      as_of: typeof links?.as_of === 'string' ? links.as_of : null,
      people: people.length,
      signed_in: people.filter((p) => p.signed_in).length,
      setup_done: people.filter((p) => p.setup_done).length,
      slack_linked: people.filter((p) => p.slack_linked).length,
      missing_from_crew_json: Array.isArray(links?.missing_from_crew_json) ? links.missing_from_crew_json.map((m) => String(m.name ?? '')).filter(Boolean) : [],
    },
    cc: await commandParts(brain, inputs, now, today),
    // F72 (0086): Home's Needs you (focus list only) and the "Decided by agents" feed.
    focus: focusFrom(await readText(join(brain, ...FOCUS_FILE))),
    decided: decidedFrom(await Promise.all([centralDay(new Date(now.getTime() - 864e5)), today]
      .map(async (day) => ({ day, text: await readText(join(brain, 'Logs', `${day}.md`)) }))), now),
  };
}

/** First row per key (the same handoff can't show twice). */
function uniq(rows) { const seen = new Set(); return rows.filter((r) => !seen.has(r.key) && seen.add(r.key)); }

// ---------------------------------------------------------------- shape check

/** Returns a list of problems; empty = OK to write. The app relies on exactly these fields. */
export function validateSnapshot(s) {
  const bad = [];
  const isStr = (v) => typeof v === 'string';
  const strOrNull = (v) => v === null || typeof v === 'string';
  const arr = (v, name) => { if (!Array.isArray(v)) { bad.push(`${name} is not a list`); return []; } return v; };
  if (!s || typeof s !== 'object' || Array.isArray(s)) return ['snapshot is not an object'];
  if (s.version !== 1) bad.push('version must be 1');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.today ?? '')) bad.push('today is not a date');
  const task = (t, n) => {
    if (!isStr(t.key) || !t.key) bad.push(`${n}.key`);
    if (!isStr(t.title) || !t.title) bad.push(`${n}.title`);
    if (!strOrNull(t.due)) bad.push(`${n}.due`);
  };
  arr(s.tasks?.zuhayr, 'tasks.zuhayr').forEach((t, i) => task(t, `tasks.zuhayr[${i}]`));
  arr(s.tasks?.claude, 'tasks.claude').forEach((t, i) => task(t, `tasks.claude[${i}]`));
  arr(s.decisions, 'decisions').forEach((d, i) => {
    if (!isStr(d.key) || !d.key) bad.push(`decisions[${i}].key`);
    if (!isStr(d.text) || !d.text) bad.push(`decisions[${i}].text`);
    if (typeof d.dollars !== 'number') bad.push(`decisions[${i}].dollars`);
    arr(d.options, `decisions[${i}].options`).forEach((o, j) => { if (!isStr(o.label) || !strOrNull(o.hint)) bad.push(`decisions[${i}].options[${j}]`); });
  });
  arr(s.handoffs, 'handoffs').forEach((x, i) => {
    for (const k of ['key', 'title', 'to', 'from', 'status']) if (!isStr(x[k])) bad.push(`handoffs[${i}].${k}`);
    if (!strOrNull(x.due)) bad.push(`handoffs[${i}].due`);
    if (typeof x.overdue !== 'boolean') bad.push(`handoffs[${i}].overdue`);
  });
  arr(s.chats, 'chats').forEach((c, i) => {
    if (!isStr(c.role) || !c.role) bad.push(`chats[${i}].role`);
    for (const k of ['chat', 'last_at', 'last_line', 'status']) if (!strOrNull(c[k])) bad.push(`chats[${i}].${k}`);
  });
  arr(s.needs, 'needs');
  const keys = Array.isArray(s.decisions) ? s.decisions.map((d) => d.key) : [];
  if (new Set(keys).size !== keys.length) bad.push('decision keys are not unique');
  if (!s.links || typeof s.links !== 'object') bad.push('links');
  bad.push(...validateCommand(s.cc));
  bad.push(...validateFocus(s));
  if (JSON.stringify(s).length > 900_000) bad.push('snapshot is over 900 KB');
  return bad;
}
