// deno test: the Agents board (F70, 0082) on the brain side. Agents write Inbox/Slate/agent-*.json;
// the light Remote sync parses them (scripts/brain-agents.mjs), sends them to agent_progress_import on
// prod and moves them to done/. The full sync never touches them.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentRows, fileParts, isAgentFile } from '../../scripts/brain-agents.mjs';
import { isRemoteFile } from '../../scripts/brain-feed.mjs';
import { remoteOnce, syncOnce } from '../../scripts/brain-sync-core.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-19T22:00:00Z');
const quiet = () => {};
const FILE = {
  at: '2026-12-19T21:50:00Z', agent: 'Email Manager', run: 'em-1219-pm', state: 'running', step: '  Writing   follow-up 3 of 8 ',
  progress: { done: 3, total: 8 }, wins: [{ kind: 'email_sent', count: 2, label: 'Sent follow-up to Kim (dental)' }, { kind: 'nope' }, 'junk'],
  needs: '', next_run: null, error: 'ignored unless failed',
};

Deno.test('file names: agent files, and the full sync leaves them', () => {
  assert(isAgentFile('agent-email-manager-20261219-215000.json'));
  assert(!isAgentFile('remote-status.json') && !isAgentFile('lead-1.json') && !isAgentFile('agent-x.txt'));
  assert(isRemoteFile('agent-email-manager-20261219-215000.json') && isRemoteFile('remote-status.json'));
  assertEquals(fileParts('agent-email-manager-20261219-215000.json'), { slug: 'email-manager', at: '2026-12-19T21:50:00' });
  assertEquals(fileParts('agent-closer-20261219-215000 2.json')?.slug, 'closer'); // a moved duplicate
  assertEquals(fileParts('agent-x.json'), null);
});

Deno.test('agentRows: shapes and trims one file', () => {
  const [r] = agentRows(JSON.stringify(FILE), 'agent-email-manager-20261219-215000.json');
  assertEquals(r.agent, 'Email Manager');
  assertEquals(r.step, 'Writing follow-up 3 of 8');
  assertEquals(r.progress, { done: 3, total: 8 });
  assertEquals(r.wins, [{ kind: 'email_sent', count: 2, label: 'Sent follow-up to Kim (dental)' }, { kind: 'other', count: 1, label: '' }]);
  assertEquals([r.needs, r.error, r.next_run], [null, null, null]); // empty needs, error only when failed
  assertEquals(agentRows(JSON.stringify({ ...FILE, state: 'failed', error: 'Gmail sign-in expired' }))[0].error, 'Gmail sign-in expired');
});

Deno.test('agentRows: falls back to the file name; drops bad states; arrays work', () => {
  const rows = agentRows(JSON.stringify([{ state: 'done' }, { state: 'sleeping', at: FILE.at, agent: 'X' }, { ...FILE, state: 'WAITING', needs: 'Send Kim the package?' }]),
    'agent-closer-20261219-101500.json');
  assertEquals(rows.length, 2);
  assertEquals([rows[0].agent, rows[0].at, rows[0].run], ['closer', '2026-12-19T10:15:00Z', null]);
  assertEquals([rows[1].state, rows[1].needs], ['waiting', 'Send Kim the package?']);
  assertEquals(agentRows('{"state":"done"}', 'notes.json'), []); // no agent, no time
});

function fakeDb(hasImport = true) {
  const calls: string[] = [];
  const query = (_p: string, sql: string) => {
    calls.push(sql);
    if (sql.includes("to_regproc('public.agent_progress_import')")) return Promise.resolve([{ ok: hasImport }]);
    if (sql.includes('to_regproc')) return Promise.resolve([{ ok: true }]);
    if (sql.includes('remote_queue_export()')) return Promise.resolve([{ q: [] }]);
    if (sql.includes('agent_progress_import(')) return Promise.resolve([{ r: { runs: 1, wins: 1, skipped: 0, unknown: [] } }]);
    if (sql.includes('agent_feed_import')) return Promise.resolve([{ r: {} }]);
    if (sql.includes('json_agg')) return Promise.resolve([{ ticks: [], answers: [] }]);
    return Promise.resolve([]);
  };
  return { calls, query };
}

async function brain(files: Record<string, string>): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-agents-test-' });
  await cp(fixture, dir, { recursive: true });
  await mkdir(join(dir, 'Inbox/Slate'), { recursive: true });
  for (const [n, t] of Object.entries(files)) await writeFile(join(dir, 'Inbox/Slate', n), t);
  return dir;
}
const inbox = async (b: string) => (await readdir(join(b, 'Inbox/Slate'))).filter((n) => n.endsWith('.json')).sort();

Deno.test('light run: agent files → agent_progress_import, moved to done; bad JSON to failed; not into the feed', async () => {
  const b = await brain({ 'agent-email-manager-20261219-215000.json': JSON.stringify(FILE), 'agent-closer-20261219-215500.json': '{nope' });
  const db = fakeDb();
  const r = await remoteOnce({ brain: b, target: 'prod', query: db.query, now, log: quiet });
  const imp = db.calls.filter((c) => c.includes('agent_progress_import('));
  assertEquals(imp.length, 1);
  assert(imp[0].includes('"run":"em-1219-pm"') && imp[0].includes('"kind":"email_sent"'));
  assert(!db.calls.some((c) => c.includes('agent_feed_import') && c.includes('em-1219-pm')), 'agent file went to the feed');
  assertEquals(await inbox(b), []);
  assert(r.changed.includes('Inbox/Slate/done/2026-12-19/agent-email-manager-20261219-215000.json'), r.changed.join(','));
  assert(r.changed.includes('Inbox/Slate/failed/2026-12-19/agent-closer-20261219-215500.json'), r.changed.join(','));
  await Deno.remove(b, { recursive: true });
});

Deno.test('light run before 0082: files stay in the inbox', async () => {
  const b = await brain({ 'agent-email-manager-20261219-215000.json': JSON.stringify(FILE) });
  const db = fakeDb(false);
  await remoteOnce({ brain: b, target: 'prod', query: db.query, now, log: quiet });
  assertEquals(await inbox(b), ['agent-email-manager-20261219-215000.json']);
  await Deno.remove(b, { recursive: true });
});

Deno.test('full sync: leaves agent files to the light run', async () => {
  const b = await brain({ 'agent-email-manager-20261219-215000.json': JSON.stringify(FILE) });
  const db = fakeDb();
  await syncOnce({ brain: b, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assert(!db.calls.some((c) => c.includes('em-1219-pm')));
  assertEquals(await inbox(b), ['agent-email-manager-20261219-215000.json']);
  await Deno.remove(b, { recursive: true });
});
