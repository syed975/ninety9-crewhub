// Agent feed (0054): the brain folder Inbox/Slate/ → agent_feed_import(). No dependencies.
//
// Agents (Claude chats, scheduled tasks) never hold a Supabase key. To report to Slate they
// write one JSON file per report to Inbox/Slate/ in the brain (format: brain
// Systems/Agent feed.md, version 1):
//   { "v": 1, "agent": "Lead Researcher", "kind": "lead|booking|task|note|status|metric",
//     "title": "short line", "body": "...", "link": "https://...", "ref": "stable id",
//     "data": {}, "at": "ISO time" }
// A file may also hold an array of these.
//
// brain-sync reads the folder (top level only), sends every envelope to agent_feed_import() on
// the live database (the database checks and caps every row again), and then MOVES each file:
//   parsed     → Inbox/Slate/done/<Central day>/<name>
//   not JSON   → Inbox/Slate/failed/<Central day>/<name>
// Files are never deleted or edited. A name already taken in that folder gets " 2", " 3" …
import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { centralDay } from './brain-snapshot.mjs';

export const INBOX = 'Inbox/Slate';
const MAX_FILES = 100;         // per run; the rest wait for the next run
const MAX_BYTES = 64 * 1024;   // a bigger file is moved to failed/
const MAX_ROWS = 200;          // what agent_feed_import takes in one call

/** The envelopes in one file's text (an object or an array of objects), each tagged with the file. */
export function envelopes(text, file) {
  const j = JSON.parse(text);
  const list = Array.isArray(j) ? j : [j];
  return list.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, 50).map((x) => ({ ...x, _file: file }));
}

/** The Remote helper's files (F59): remote-<press id>.json and remote-status.json, and the agents'
 *  progress files (F70): agent-<slug>-<time>.json. Only the light Remote sync (remoteOnce) reads
 *  these; the full sync leaves them, so the two never move the same file. */
export const isRemoteFile = (name) => /^(remote|agent)-/i.test(name);

/** Read Inbox/Slate/*.json (only names that pass `keep`). Returns { rows, good: [file names], bad: [file names] }.
 *  parse: a file's text → its rows (default: feed envelopes; F70 agent files use agentRows). */
export async function readInbox(brain, keep = () => true, parse = envelopes) {
  let names = [];
  try {
    names = (await readdir(join(brain, INBOX), { withFileTypes: true }))
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.json') && keep(d.name)).map((d) => d.name).sort().slice(0, MAX_FILES);
  } catch { return { rows: [], good: [], bad: [] }; }
  const rows = [];
  const good = [];
  const bad = [];
  for (const n of names) {
    const path = join(brain, INBOX, n);
    try {
      if ((await stat(path)).size > MAX_BYTES) throw new Error('too big');
      const rs = parse(await readFile(path, 'utf8'), n);
      if (rows.length + rs.length > MAX_ROWS) break; // this file and the rest wait for the next run
      rows.push(...rs);
      good.push(n);
    } catch { bad.push(n); }
  }
  return { rows, good, bad };
}

/** Move files out of the inbox (never overwrite). Returns every path that changed (old and new). */
export async function moveOut(brain, names, sub, now = new Date()) {
  const changed = [];
  if (!names.length) return changed;
  const dir = `${INBOX}/${sub}/${centralDay(now)}`;
  await mkdir(join(brain, dir), { recursive: true });
  for (const n of names) {
    const base = n.replace(/\.json$/i, '');
    for (let i = 1; i < 100; i++) {
      const to = `${dir}/${i > 1 ? `${base} ${i}` : base}.json`;
      try { await stat(join(brain, to)); continue; } catch { /* free */ }
      await rename(join(brain, INBOX, n), join(brain, to));
      changed.push(`${INBOX}/${n}`, to);
      break;
    }
  }
  return changed;
}
