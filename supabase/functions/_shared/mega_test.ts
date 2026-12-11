// MEGA folders (0035): naming, idempotency, dry run, and one bad shoot not stopping the rest.
// Uses a fake megajs account (no network; mega.nz is never called).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { clean, type Deps, folderName, MAX_NAME, type MegaAccount, type MegaNode, type Result, runMegaFolders, SUBFOLDERS, type Todo, TOP, withRetry } from './mega.ts';

// ---------------------------------------------------------------- fake megajs

let seq = 0;
interface Fake { calls: { mkdir: number; link: number }; failOn?: (name: string) => Error | null }
function node(fake: Fake, files: Record<string, MegaNode>, name: string | null): MegaNode {
  const n: MegaNode = {
    nodeId: 'h' + (++seq), name, directory: true, children: [],
    mkdir(child: string) {
      const err = fake.failOn?.(child);
      if (err) return Promise.reject(err);
      fake.calls.mkdir++;
      const c = node(fake, files, child);
      n.children!.push(c);
      return Promise.resolve(c);
    },
    link() { fake.calls.link++; return Promise.resolve(`https://mega.nz/folder/${n.nodeId}#key`); },
  };
  files[n.nodeId!] = n;
  return n;
}
function account(fake: Fake): MegaAccount & { closed: boolean } {
  const files: Record<string, MegaNode> = {};
  const acc = { root: node(fake, files, 'Cloud Drive'), files, closed: false, close() { acc.closed = true; } };
  return acc;
}

const todo = (id: string, label = 'IANT Jummah', kind = 'Video', day = '2026-12-12', handle: string | null = null): Todo =>
  ({ shoot_id: id, day, label, kind, status: 'queued', folder_handle: handle, final_handle: null });

function deps(acc: MegaAccount | null, list: Todo[], extra: Partial<Deps> = {}) {
  const saved: Result[] = [], logs: [boolean, string][] = [];
  const d: Deps = {
    connect: () => Promise.resolve(acc),
    claim: () => Promise.resolve(list),
    save: (r) => { saved.push(r); return Promise.resolve(); },
    log: (ok, msg) => { logs.push([ok, msg]); return Promise.resolve(); },
    handleTaken: () => Promise.resolve(false),
    sleep: () => Promise.resolve(),
    ...extra,
  };
  return { d, saved, logs };
}

// ---------------------------------------------------------------- naming

Deno.test('folder name: date, label, job type', () => {
  assertEquals(folderName('2026-12-12', 'IANT Jummah', 'Video'), '2026-12-12 IANT Jummah - Video');
});

Deno.test('folder name: no slashes or reserved characters, single spaces', () => {
  const n = folderName('2026-12-12', 'Smith / Jones: "Q&A"\n<wedding>|*?', 'Photo/Video');
  assert(!/[\\/:*?"<>|\n]/.test(n), n);
  assert(!/\s{2}/.test(n), n);
  assertEquals(n, '2026-12-12 Smith - Jones- -Q&A- -wedding---- - Photo-Video');
  assertEquals(clean('  ..hidden.  '), 'hidden');
  assertEquals(clean('../../etc'), 'etc');
});

Deno.test('folder name: max length keeps the date and job type', () => {
  const n = folderName('2026-12-12', 'x'.repeat(500), 'Video');
  assert(n.length <= MAX_NAME, String(n.length));
  assert(n.startsWith('2026-12-12 x'));
  assert(n.endsWith(' - Video'));
});

Deno.test('folder name: empty parts fall back', () => {
  assertEquals(folderName('bad', '  / ', ''), 'no-date Shoot - Shoot');
  assertEquals(folderName('2026-12-12', '', ''), '2026-12-12 Shoot - Shoot');
});

// ---------------------------------------------------------------- making folders

Deno.test('makes the top folder, the shoot folder, 4 subfolders and 2 links', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const { d, saved } = deps(acc, [todo('s1')]);
  const out = await runMegaFolders(d);
  assertEquals(out, 'made 1, errors 0');
  const top = acc.root.children!.find((c) => c.name === TOP)!;
  const shoot = top.children![0];
  assertEquals(shoot.name, '2026-12-12 IANT Jummah - Video');
  assertEquals(shoot.children!.map((c) => c.name), [...SUBFOLDERS]);
  assertEquals(saved[0].status, 'made');
  assertEquals(saved[0].folder_url, `https://mega.nz/folder/${shoot.nodeId}#key`);
  assertEquals(saved[0].final_handle, shoot.children![3].nodeId);
  assert(saved[0].final_url!.includes(shoot.children![3].nodeId!));
  assertEquals(fake.calls.mkdir, 6);
  assert(acc.closed, 'logs out after the run');
});

Deno.test('idempotent: a second run reuses every folder', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  await runMegaFolders(deps(acc, [todo('s1')]).d);
  const before = fake.calls.mkdir;
  const { d, saved } = deps(acc, [todo('s1')]);
  await runMegaFolders(d);
  assertEquals(fake.calls.mkdir, before, 'no new folders');
  const top = acc.root.children!.filter((c) => c.name === TOP);
  assertEquals(top.length, 1);
  assertEquals(top[0].children!.length, 1);
  assertEquals(saved[0].status, 'made');
});

Deno.test('idempotent: reuses the saved handle even if the title changed', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const first = deps(acc, [todo('s1')]);
  await runMegaFolders(first.d);
  const handle = first.saved[0].folder_handle!;
  const { d, saved } = deps(acc, [todo('s1', 'New title', 'Video', '2026-12-12', handle)]);
  await runMegaFolders(d);
  assertEquals(saved[0].folder_handle, handle);
  assertEquals(acc.root.children!.find((c) => c.name === TOP)!.children!.length, 1);
});

Deno.test('same name on another shoot gets " (2)"', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const a = deps(acc, [todo('s1')]);
  await runMegaFolders(a.d);
  const taken = a.saved[0].folder_handle!;
  const { d, saved } = deps(acc, [todo('s2')], { handleTaken: (h, id) => Promise.resolve(h === taken && id !== 's1') });
  await runMegaFolders(d);
  assertEquals(saved[0].folder_name, '2026-12-12 IANT Jummah - Video (2)');
  assert(saved[0].folder_handle !== taken);
});

// ---------------------------------------------------------------- dry run

Deno.test('dry run when the secrets are missing: logs, writes nothing to MEGA', async () => {
  let claimedWithDry: boolean | null = null;
  const { d, saved, logs } = deps(null, [todo('s1'), todo('s2', 'Wedding', 'Photo')], {
    claim: (withDry) => { claimedWithDry = withDry; return Promise.resolve([todo('s1'), todo('s2', 'Wedding', 'Photo')]); },
  });
  const out = await runMegaFolders(d);
  assertEquals(out, 'dry run: 2 shoot(s)');
  assertEquals(claimedWithDry, false, 'dry-run rows are not picked again in a dry run');
  assertEquals(saved.map((s) => s.status), ['dry-run', 'dry-run']);
  assert(saved.every((s) => !s.folder_url && !s.final_url && !s.folder_handle));
  assert(logs[0][1].includes(`/${TOP}/2026-12-12 IANT Jummah - Video/`), logs[0][1]);
});

// ---------------------------------------------------------------- errors

Deno.test('an error on one shoot does not stop the others', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 }, failOn: (n) => n.includes('Broken') ? new Error('EACCESS (-11): Access violation') : null };
  const acc = account(fake);
  const { d, saved, logs } = deps(acc, [todo('s1', 'First'), todo('s2', 'Broken'), todo('s3', 'Third')]);
  const out = await runMegaFolders(d);
  assertEquals(out, 'made 2, errors 1');
  assertEquals(saved.map((s) => [s.shoot_id, s.status]), [['s1', 'made'], ['s2', 'error'], ['s3', 'made']]);
  assert(saved[1].error!.includes('EACCESS'));
  assert(logs.some(([ok, m]) => !ok && m.includes('s2')));
  assert(acc.closed);
});

Deno.test('busy / rate limit errors are retried with back-off', async () => {
  let n = 0;
  const waits: number[] = [];
  const fake: Fake = { calls: { mkdir: 0, link: 0 }, failOn: (name) => name === SUBFOLDERS[0] && n++ < 2 ? new Error('ERATELIMIT (-4): You have exceeded') : null };
  const acc = account(fake);
  const { d, saved } = deps(acc, [todo('s1')], { sleep: (ms) => { waits.push(ms); return Promise.resolve(); } });
  await runMegaFolders(d);
  assertEquals(saved[0].status, 'made');
  assertEquals(waits, [1000, 2000]);
});

Deno.test('withRetry gives up on other errors at once', async () => {
  let calls = 0;
  const err = await withRetry(() => { calls++; return Promise.reject(new Error('ENOENT (-9)')); }, () => Promise.resolve()).catch((e) => e);
  assertEquals(calls, 1);
  assert(String(err).includes('ENOENT'));
});

Deno.test('login failure marks the shoots with an error and hides the secrets', async () => {
  const { d, saved, logs } = deps(null, [todo('s1')], { connect: () => Promise.reject(new Error('bad login for zz@example.test / hunter2')) });
  const out = await runMegaFolders(d, ['zz@example.test', 'hunter2']);
  assert(out.startsWith('MEGA login failed'));
  assertEquals(saved[0].status, 'error');
  assert(!saved[0].error!.includes('hunter2') && !saved[0].error!.includes('zz@example.test'), saved[0].error!);
  assert(!logs.some(([, m]) => m.includes('hunter2')));
});

Deno.test('nothing to do: logs out and writes nothing', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, []);
  assertEquals(await runMegaFolders(d), 'nothing to make');
  assertEquals(saved.length, 0);
  assert(acc.closed);
});
