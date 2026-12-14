// deno test: runner files on claude/* branches (0067, F55). The runner can only push to claude/*
// branches; brain-sync lists Inbox/Slate/*.json at each tip (fake git here), asks prod which blob
// shas are imported already, reads only the new ones and sends them to feed_branch_import(). Prod
// only, read only (nothing moved or pushed), and a new branch file changes the run's hash.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { inboxBlobs, listBranchFiles, readBranchFiles } from '../../scripts/brain-branches.mjs';
import { syncOnce } from '../../scripts/brain-sync-core.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-12T16:00:00Z');
const quiet = () => {};
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), M = 'd'.repeat(40);
const T1 = '1'.repeat(40), T2 = '2'.repeat(40);
const DROP = [{ v: 1, agent: 'Slate Drop', kind: 'booking', title: 'Retainer: Rls Branch', ref: 'drop-1', data: { type: 'retainer', client: 'Rls Branch' } },
  { v: 1, agent: 'Remote runner', kind: 'status', title: 'Drop read', data: { command_id: '00000000-0000-0000-0000-000000000001', status: 'done', result: '1 ticket added to Schedule' } }];

/** A fake `git` for two claude/* branches, one other remote branch and main. */
function fakeGit(blobs: Record<string, string> = { [A]: JSON.stringify(DROP), [B]: '{not json', [C]: JSON.stringify(DROP[0]) }) {
  const calls: string[][] = [];
  const git = (args: string[]) => {
    calls.push(args);
    if (args[0] === 'for-each-ref') return `refs/remotes/origin/claude/drop-1 ${T1}\nrefs/remotes/origin/claude/drop-2 ${T2}\n`;
    if (args[0] === 'ls-tree' && args[1] === 'HEAD') return `100644 blob ${M}\tInbox/Slate/on-main.json\n`;
    if (args[0] === 'ls-tree' && args[1] === T1) {
      return [`100644 blob ${A}\tInbox/Slate/drop-1.json`, `100644 blob ${B}\tInbox/Slate/bad.json`, `100644 blob ${M}\tInbox/Slate/on-main.json`,
        `040000 tree ${C}\tInbox/Slate/done`, `100644 blob ${C}\tInbox/Slate/notes.md`].join('\n');
    }
    if (args[0] === 'ls-tree' && args[1] === T2) return `100644 blob ${A}\tInbox/Slate/drop-1.json\n100644 blob ${C}\tInbox/Slate/drop-2.json\n`;
    if (args[0] === 'cat-file') { if (blobs[args[2]] == null) throw new Error('no blob'); return blobs[args[2]]; }
    throw new Error('unexpected git ' + args.join(' '));
  };
  return { git, calls };
}

Deno.test('inboxBlobs: only .json blobs directly in Inbox/Slate/', () => {
  assertEquals(inboxBlobs(`100644 blob ${A}\tInbox/Slate/x.json\n040000 tree ${B}\tInbox/Slate/done\n100644 blob ${C}\tInbox/Slate/done/y.json\n100644 blob ${M}\tInbox/Slate/z.md`),
    [{ sha: A, path: 'Inbox/Slate/x.json' }]);
});

Deno.test('listBranchFiles: each blob once, files main already has skipped', () => {
  const { git } = fakeGit();
  assertEquals(listBranchFiles(git), [
    { branch: 'claude/drop-1', path: 'Inbox/Slate/drop-1.json', sha: A },
    { branch: 'claude/drop-1', path: 'Inbox/Slate/bad.json', sha: B },
    { branch: 'claude/drop-2', path: 'Inbox/Slate/drop-2.json', sha: C },
  ]);
  assertEquals(listBranchFiles(() => { throw new Error('no git'); }), []);
});

Deno.test('readBranchFiles: rows tagged with the plain file name; bad JSON → no rows', () => {
  const { git } = fakeGit();
  const r = readBranchFiles(git, [{ branch: 'claude/drop-1', path: 'Inbox/Slate/drop-1.json', sha: A }, { branch: 'claude/drop-1', path: 'Inbox/Slate/bad.json', sha: B }]);
  assertEquals(r[0].rows.length, 2);
  assertEquals(r[0].rows[0]._file, 'drop-1.json');
  assertEquals(r[1].rows, []);
});

function fakeDb(seen: string[] = []) {
  const calls: { project: string; sql: string }[] = [];
  const query = (project: string, sql: string) => {
    calls.push({ project, sql });
    if (sql.includes('to_regproc')) return Promise.resolve([{ ok: true }]);
    if (sql.includes('to_regclass')) return Promise.resolve([{ ok: false }]);
    if (sql.includes('feed_branch_seen')) return Promise.resolve([{ s: seen }]);
    if (sql.includes('feed_branch_import')) return Promise.resolve([{ r: { files: 1, seen: 0, bad: 0 } }]);
    if (sql.includes('input_hash')) return Promise.resolve([{ input_hash: null }]);
    if (sql.includes('json_agg')) return Promise.resolve([{ ticks: [], answers: [] }]);
    return Promise.resolve([]);
  };
  return { calls, query };
}

async function brainCopy(): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-branch-test-' });
  await cp(fixture, dir, { recursive: true });
  await mkdir(join(dir, 'Inbox/Slate'), { recursive: true });
  return dir;
}

Deno.test('prod: only blobs prod has not seen are read and imported; nothing is written for them', async () => {
  const brain = await brainCopy();
  const { git, calls } = fakeGit();
  const db = fakeDb([A]);
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet, git });
  const imp = db.calls.filter((c) => c.sql.includes('public.feed_branch_import('));
  assertEquals(imp.length, 1);
  assert(imp[0].project === 'prod');
  assert(!imp[0].sql.includes(A) && imp[0].sql.includes(B) && imp[0].sql.includes(C), 'sent the wrong files');
  assert(imp[0].sql.includes('"_file":"drop-2.json"'));
  assert(!calls.some((a) => a[0] === 'cat-file' && a[2] === A), 'read a blob prod already imported');
  assert(!calls.some((a) => ['push', 'commit', 'checkout', 'add'].includes(a[0])), 'touched a runner branch');
  assert(!r.changed.some((p) => p.includes('drop-')), 'wrote a brain file for a branch report');
  await Deno.remove(brain, { recursive: true });
});

Deno.test('staging or no git: branches are not read', async () => {
  const brain = await brainCopy();
  const { git, calls } = fakeGit();
  const db = fakeDb();
  await syncOnce({ brain, sha: 'abc1234', target: 'staging', query: db.query, now, log: quiet, git });
  assertEquals(calls.length, 0);
  await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assert(!db.calls.some((c) => c.sql.includes('feed_branch')));
  await Deno.remove(brain, { recursive: true });
});

Deno.test('a new runner file changes the hash (the run is not skipped)', async () => {
  const brain = await brainCopy();
  const hashOf = async (git: (a: string[]) => string) => {
    const db = fakeDb([A, B, C]);
    await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet, git });
    const up = db.calls.find((c) => c.sql.includes('brain_snapshot') && /input_hash/.test(c.sql) && /insert|update/i.test(c.sql));
    return (/'([0-9a-f]{64})'/.exec(up?.sql ?? '') ?? /([0-9a-f]{64})/.exec(up?.sql ?? ''))?.[1];
  };
  const one = await hashOf(fakeGit().git);
  const none = await hashOf(() => '');
  assert(one && none && one !== none, 'hash did not change with a branch file');
  await Deno.remove(brain, { recursive: true });
});
