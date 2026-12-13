// deno test: the cockpit (0065) on the brain side. Presses reach agents as 'remote' handoffs
// ("from: Zuhayr (via Remote)", with remote_id); the Remote runner's Inbox/Slate/remote-<id>.json
// answers go through agent_feed_import on prod (the database routes them to remote_commands) and
// move to done/; Zuhayr's Decisions answers land in .tools/state/crewhub-decisions.json (prod only).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { COMMAND_PATH, commandNote, commandPath, syncOnce } from '../../scripts/brain-sync-core.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-13T22:00:00Z');
const quiet = () => {};
const RID = '0b6c3c1e-1111-4222-8333-944455556666';
const CMD = { id: '0b6c3c1e-aaaa-4bbb-8ccc-9ddddeeeefff', agent: 'Deal Desk', kind: 'remote', urgent: true, remote_id: RID,
  created_at: '2026-12-13T21:58:00Z', body: 'Zuhayr tapped Run now in Slate (Remote): do your next scheduled step.' };

Deno.test('remote handoff: from Zuhayr (via Remote), remote_id, the command_id line', () => {
  const note = commandNote(CMD, 'Dec 13, 3:58 PM');
  assert(note.includes('from: Zuhayr (via Remote)'));
  assert(note.includes(`remote_id: ${RID}`));
  assert(note.includes(`"command_id": "${RID}"`));
  assert(note.includes('# Zuhayr (Remote): Zuhayr tapped Run now'));
  const p = commandPath(CMD);
  assert(COMMAND_PATH.test(p), p);
  assert(p.startsWith('Handoffs/2026-12-13 Slate remote '));
  // Other kinds keep "via Slate" and no remote lines.
  const old = commandNote({ ...CMD, kind: 'command', remote_id: null }, 'x');
  assert(old.includes('from: Zuhayr (via Slate)') && !old.includes('remote_id'));
});

function fakeDb(decided: unknown[] = []) {
  const calls: { project: string; sql: string }[] = [];
  const query = (project: string, sql: string) => {
    calls.push({ project, sql });
    if (sql.includes('to_regproc')) return Promise.resolve([{ ok: true }]);
    if (sql.includes('to_regclass')) return Promise.resolve([{ ok: false }]);
    if (sql.includes('remote_decisions_export')) return Promise.resolve([{ d: decided }]);
    if (sql.includes('agent_feed_import')) return Promise.resolve([{ r: { added: 0, updated: 0, skipped: 0, remote: { commands: 1 } } }]);
    if (sql.includes('json_agg')) return Promise.resolve([{ ticks: [], answers: [] }]);
    return Promise.resolve([]);
  };
  return { calls, query };
}

async function brain(files: Record<string, string>): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-remote-test-' });
  await cp(fixture, dir, { recursive: true });
  await mkdir(join(dir, 'Inbox/Slate'), { recursive: true });
  for (const [n, t] of Object.entries(files)) await writeFile(join(dir, 'Inbox/Slate', n), t);
  return dir;
}

const ANSWER = { v: 1, agent: 'Remote runner', kind: 'status', title: 'Deal Desk ran', ref: `remote-${RID}`,
  data: { command_id: RID, status: 'done', steps: ['Firing Deal Desk', 'Done'], result: '43 deals checked' } };

Deno.test('prod: the runner answer goes to agent_feed_import (routed in SQL) and moves to done', async () => {
  const b = await brain({ [`remote-${RID}.json`]: JSON.stringify(ANSWER) });
  const db = fakeDb([{ id: RID, key: 'rep:1', question: 'Diana: who shoots?', choice: 'Hadi', agent: 'Deal Desk', status: 'queued', at: '2026-12-13T21:00:00Z' }]);
  const r = await syncOnce({ brain: b, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  const imp = db.calls.find((c) => c.sql.includes('public.agent_feed_import('));
  assert(imp && imp.project === 'prod' && imp.sql.includes(`"command_id":"${RID}"`) && imp.sql.includes('"steps":["Firing Deal Desk","Done"]'));
  assert(r.changed.includes(`Inbox/Slate/done/2026-12-13/remote-${RID}.json`));
  const f = JSON.parse(await readFile(join(b, '.tools/state/crewhub-decisions.json'), 'utf8'));
  assertEquals(f.decisions, [{ id: RID, key: 'rep:1', question: 'Diana: who shoots?', choice: 'Hadi', agent: 'Deal Desk', status: 'queued', at: '2026-12-13T21:00:00Z' }]);
  assert(r.changed.includes('.tools/state/crewhub-decisions.json'));
  await Deno.remove(b, { recursive: true });
});

Deno.test('staging: no runner import, no decisions file', async () => {
  const b = await brain({ [`remote-${RID}.json`]: JSON.stringify(ANSWER) });
  const db = fakeDb();
  const r = await syncOnce({ brain: b, sha: 'abc1234', target: 'staging', query: db.query, now, log: quiet });
  assert(!db.calls.some((c) => c.sql.includes('agent_feed_import') || c.sql.includes('remote_decisions_export')));
  assertEquals(r.changed, []);
  await Deno.remove(b, { recursive: true });
});
