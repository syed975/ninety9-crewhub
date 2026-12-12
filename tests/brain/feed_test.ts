// deno test: the agent feed (0054). Inbox/Slate/*.json → agent_feed_import() on prod only, then
// the files move to Inbox/Slate/done/<day>/ (bad JSON to failed/). Nothing is ever deleted, and a
// staging run neither imports nor moves anything.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { envelopes, moveOut, readInbox } from '../../scripts/brain-feed.mjs';
import { syncOnce } from '../../scripts/brain-sync-core.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-12T16:00:00Z'); // Dec 12, Central
const quiet = () => {};

async function brainWithInbox(files: Record<string, string>): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-feed-test-' });
  await cp(fixture, dir, { recursive: true });
  await mkdir(join(dir, 'Inbox/Slate'), { recursive: true });
  for (const [n, t] of Object.entries(files)) await writeFile(join(dir, 'Inbox/Slate', n), t);
  return dir;
}

const REPORT = { v: 1, agent: 'Lead Researcher', kind: 'lead', title: 'Fixture Dental, Plano', ref: 'lead-fixture-1', data: { notion_id: 'abc' } };

Deno.test('envelopes: one object or an array, each tagged with its file', () => {
  assertEquals(envelopes(JSON.stringify(REPORT), 'a.json'), [{ ...REPORT, _file: 'a.json' }]);
  assertEquals(envelopes(JSON.stringify([REPORT, 5, null, [1]]), 'b.json').length, 1);
});

Deno.test('readInbox + moveOut: good files to done/<day>, bad to failed/<day>, never overwritten', async () => {
  const brain = await brainWithInbox({ 'a.json': JSON.stringify(REPORT), 'b.json': '{not json', 'notes.md': 'ignored' });
  const inbox = await readInbox(brain);
  assertEquals(inbox.good, ['a.json']);
  assertEquals(inbox.bad, ['b.json']);
  assertEquals(inbox.rows.length, 1);
  await mkdir(join(brain, 'Inbox/Slate/done/2026-12-12'), { recursive: true });
  await writeFile(join(brain, 'Inbox/Slate/done/2026-12-12/a.json'), 'older');
  const moved = await moveOut(brain, inbox.good, 'done', now);
  assertEquals(moved, ['Inbox/Slate/a.json', 'Inbox/Slate/done/2026-12-12/a 2.json']);
  assertEquals(await readFile(join(brain, 'Inbox/Slate/done/2026-12-12/a.json'), 'utf8'), 'older');
  assertEquals((await readdir(join(brain, 'Inbox/Slate'))).sort(), ['b.json', 'done', 'notes.md']);
  await Deno.remove(brain, { recursive: true });
});

function fakeDb(hasFeed = true) {
  const calls: { project: string; sql: string }[] = [];
  const query = (project: string, sql: string) => {
    calls.push({ project, sql });
    if (sql.includes('to_regproc')) return Promise.resolve([{ ok: hasFeed }]);
    if (sql.includes('to_regclass')) return Promise.resolve([{ ok: false }]);
    if (sql.includes('agent_feed_import')) return Promise.resolve([{ r: { added: 1, updated: 0, skipped: 0 } }]);
    if (sql.includes('json_agg')) return Promise.resolve([{ ticks: [], answers: [] }]);
    return Promise.resolve([]);
  };
  return { calls, query };
}

Deno.test('prod: reports are imported, then moved out of the inbox', async () => {
  const brain = await brainWithInbox({ 'r1.json': JSON.stringify(REPORT), 'bad.json': 'nope' });
  const db = fakeDb();
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  const imp = db.calls.find((c) => c.sql.includes('public.agent_feed_import('));
  assert(imp && imp.project === 'prod', 'not imported on prod');
  assert(imp.sql.includes('lead-fixture-1') && imp.sql.includes('"_file":"r1.json"'));
  for (const p of ['Inbox/Slate/r1.json', 'Inbox/Slate/done/2026-12-12/r1.json', 'Inbox/Slate/bad.json', 'Inbox/Slate/failed/2026-12-12/bad.json']) {
    assert(r.changed.includes(p), `changed misses ${p}`);
  }
  assertEquals(JSON.parse(await readFile(join(brain, 'Inbox/Slate/done/2026-12-12/r1.json'), 'utf8')).ref, 'lead-fixture-1');
  await Deno.remove(brain, { recursive: true });
});

Deno.test('staging: the inbox is not imported and not moved', async () => {
  const brain = await brainWithInbox({ 'r1.json': JSON.stringify(REPORT) });
  const db = fakeDb();
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'staging', query: db.query, now, log: quiet });
  assert(!db.calls.some((c) => c.sql.includes('agent_feed_import')), 'staging imported the feed');
  assertEquals(r.changed, []);
  assertEquals(await readdir(join(brain, 'Inbox/Slate')), ['r1.json']);
  await Deno.remove(brain, { recursive: true });
});

Deno.test('a database without 0054: files stay in the inbox', async () => {
  const brain = await brainWithInbox({ 'r1.json': JSON.stringify(REPORT) });
  const db = fakeDb(false);
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assert(!r.changed.some((p) => p.startsWith('Inbox/')));
  assertEquals(await readdir(join(brain, 'Inbox/Slate')), ['r1.json']);
  await Deno.remove(brain, { recursive: true });
});
