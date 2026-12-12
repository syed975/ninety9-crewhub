// MEGA folders (0035, 0037 layout): naming, idempotency, dry run, and one bad shoot not stopping the rest.
// Uses a fake megajs account (mega_fake.ts; no network, mega.nz is never called).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { clean, clientFolder, findTop, folderName, INBOX, MAX_NAME, RETAINERS, runOps, SHARE_READONLY, TASKS, TREE, runMegaFolders, TOP, withRetry } from './mega.ts';
import { account, deps, type Fake, node, RET, todo, under } from './mega_fake.ts';

// ---------------------------------------------------------------- naming

Deno.test('folder name: date and shoot (client first, F18)', () => {
  assertEquals(folderName('2026-12-12', 'IANT Jummah'), '2026-12-12 IANT Jummah');
  assertEquals(clientFolder('Elevation'), 'Elevation');
  assertEquals(clientFolder(null), INBOX);
  assertEquals(clientFolder(' / '), INBOX);
  assertEquals(clientFolder('A/B: "C"'), 'A-B- -C-');
});

Deno.test('folder name: no slashes or reserved characters, single spaces', () => {
  const n = folderName('2026-12-12', 'Smith / Jones: "Q&A"\n<wedding>|*?');
  assert(!/[\\/:*?"<>|\n]/.test(n), n);
  assert(!/\s{2}/.test(n), n);
  assertEquals(n, '2026-12-12 Smith - Jones- -Q&A- -wedding----');
  assertEquals(clean('  ..hidden.  '), 'hidden');
  assertEquals(clean('../../etc'), 'etc');
});

Deno.test('folder name: max length keeps the date', () => {
  const n = folderName('2026-12-12', 'x'.repeat(500));
  assert(n.length <= MAX_NAME, String(n.length));
  assert(n.startsWith('2026-12-12 x'));
});

Deno.test('folder name: empty parts fall back', () => {
  assertEquals(folderName('bad', '  / '), 'no-date Job');
  assertEquals(folderName('2026-12-12', ''), '2026-12-12 Job');
});

// ---------------------------------------------------------------- making folders

const JOB = '2026-12-12 IANT Jummah';
const PATH = `${RETAINERS}/IANT/2026-12/${JOB}`;

Deno.test('retainer: Retainers/<Client>/<YYYY-MM>/<date> <Job>, Raw + Delivery tree, links to each', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const { d, saved } = deps(acc, [todo('s1')]);
  const out = await runMegaFolders(d);
  assertEquals(out, 'made 1, errors 0');
  const shoot = under(acc)[0];
  assertEquals(shoot.name, JOB);
  assertEquals(saved[0].folder_name, PATH);
  assertEquals(shoot.children!.map((c) => c.name), ['Raw', 'Delivery']);
  const delivery = shoot.children![1];
  assertEquals(delivery.children!.map((c) => c.name), ['Photos', 'Video', 'Graphics']);
  assertEquals(delivery.children![1].children!.map((c) => c.name), ['Short form', 'Long form']);
  assertEquals(saved[0].status, 'made');
  assertEquals(saved[0].folder_url, `https://mega.nz/fm/${shoot.nodeId}`);
  assert(saved[0].raw_url!.includes(shoot.children![0].nodeId!));
  assert(saved[0].delivery_url!.includes(delivery.nodeId!));
  assert(saved[0].photos_url!.includes(delivery.children![0].nodeId!));
  assert(saved[0].short_url!.includes(delivery.children![1].children![0].nodeId!));
  assert(saved[0].long_url!.includes(delivery.children![1].children![1].nodeId!));
  assert(saved[0].graphics_url!.includes(delivery.children![2].nodeId!));
  // The F17/F18 readers (edit board, approve) now point at Delivery.
  assertEquals([saved[0].final_url, saved[0].edits_url, saved[0].final_handle], [saved[0].delivery_url, saved[0].delivery_url, delivery.nodeId]);
  assertEquals(fake.calls.mkdir, 5 + TREE.length); // top, Retainers, client, month, job + the tree
  assertEquals(fake.calls.link, 0); // F28: /fm/ links, no export calls
  assert(saved[0].raw_url!.startsWith("https://mega.nz/fm/"));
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
  assertEquals(acc.root.children!.filter((c) => c.name === TOP).length, 1);
  assertEquals(under(acc).length, 1);
  assertEquals(saved[0].status, 'made');
});

Deno.test('idempotent: reuses the saved handle even if the title changed', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const first = deps(acc, [todo('s1')]);
  await runMegaFolders(first.d);
  const handle = first.saved[0].folder_handle!;
  const { d, saved } = deps(acc, [todo('s1', 'New title', 'Video', '2026-12-12', handle)]);
  await runMegaFolders(d);
  assertEquals(saved[0].folder_handle, handle);
  assertEquals(under(acc).length, 1);
});

Deno.test('renamed or moved inside MEGA: same node, same links, no new folder (no relayout)', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const first = deps(acc, [todo('s1')]);
  await runMegaFolders(first.d);
  const { folder_handle: handle, folder_url: url, delivery_url: del } = first.saved[0];
  // Zuhayr renames it and drags it into another folder in the MEGA app.
  const shoot = acc.files[handle!];
  const other = await acc.root.children!.find((c) => c.name === TOP)!.mkdir('Elevation');
  shoot.parent!.children = shoot.parent!.children!.filter((c) => c !== shoot);
  shoot.name = '2026-12-12 Jummah final cut'; shoot.parent = other; other.children!.push(shoot);
  const before = fake.calls.mkdir;
  const { d, saved } = deps(acc, [todo('s1', 'IANT Jummah', 'Video', '2026-12-12', handle)]);
  await runMegaFolders(d);
  assertEquals(fake.calls.mkdir, before, 'nothing new made');
  assertEquals([saved[0].folder_handle, saved[0].folder_url, saved[0].delivery_url], [handle, url, del]);
  assertEquals(saved[0].folder_name, 'Elevation/2026-12-12 Jummah final cut');
});

Deno.test('no client: _Inbox with the same tree', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [todo('s1', 'Event photos', 'Photo', '2026-12-13', null, null)]);
  await runMegaFolders(d);
  assertEquals(saved[0].folder_name, '_Inbox/2026-12-13 Event photos');
  assertEquals(under(acc, INBOX)[0].children!.map((c) => c.name), ['Raw', 'Delivery']);
});

Deno.test('edit-only ticket: <date> <Project> under the client and month, same tree', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [{ ...todo('j1', 'Ramadan reel', 'edit', '2026-12-15', null, 'ICF'), type: 'edit', store: 'job' }]);
  await runMegaFolders(d);
  const job = under(acc, ...RET('ICF'))[0];
  assertEquals(job.name, '2026-12-15 Ramadan reel');
  assertEquals(job.children!.map((c) => c.name), ['Raw', 'Delivery']);
  assertEquals([saved[0].store, saved[0].folder_name], ['job', `${RETAINERS}/ICF/2026-12/2026-12-15 Ramadan reel`]);
  assert(saved[0].short_url);
});

Deno.test('task with a folder: _Tasks/<date> <title>, no subfolders, no Raw / Delivery links', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [{ ...todo('k1', 'Pick up gear', 'Task', '2026-12-12', null, null), type: 'task', store: 'job' }]);
  await runMegaFolders(d);
  const job = under(acc, TASKS)[0];
  assertEquals([job.name, job.children!.length], ['2026-12-12 Pick up gear', 0]);
  assertEquals([saved[0].folder_name, saved[0].raw_url, saved[0].delivery_url, saved[0].final_url], ['_Tasks/2026-12-12 Pick up gear', null, null, null]);
});

Deno.test('sortable names: ISO date first, one month folder each', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  await runMegaFolders(deps(acc, [todo('s1', 'B', 'Video', '2026-12-20'), todo('s2', 'A', 'Video', '2026-12-03'), todo('s3', 'C', 'Video', '2027-01-02')]).d);
  assertEquals(under(acc, RETAINERS, 'IANT').map((c) => c.name).sort(), ['2026-12', '2027-01']);
  assertEquals(under(acc).map((c) => c.name!).sort(), ['2026-12-03 A', '2026-12-20 B']);
});

// ---------------------------------------------------------------- helper account (kept path)

/** The F18 helper path: Zuhayr's main account shares /Ninety9 Crew into a helper account. */
function helperAccount(fake: Fake, writable: boolean) {
  const acc = account(fake);
  const share = node(fake, acc.files, TOP); // incoming share: not under the helper's Cloud Drive
  const ret = node(fake, acc.files, RETAINERS, share); share.children!.push(ret);
  if (!writable) fake.readOnly = new Set([share, ret]);
  return { acc, share };
}

Deno.test('helper path: finds Ninety9 Crew among incoming shares and makes everything inside it', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const { acc, share } = helperAccount(fake, true);
  assertEquals(findTop(acc), { node: share, shared: true });
  const { d, saved } = deps(acc, [todo('s1')]);
  assertEquals(await runMegaFolders(d), 'made 1, errors 0');
  assertEquals(acc.root.children!.length, 0, 'nothing made in the helper\'s own drive');
  assertEquals(saved[0].folder_name, PATH);
});

Deno.test('helper path, read-only share: a clear error on every job', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const { acc } = helperAccount(fake, false);
  const { d, saved } = deps(acc, [todo('s1'), todo('s2', 'Other', 'Video', '2026-12-13', null, 'ICF')]);
  assertEquals(await runMegaFolders(d), 'made 0, errors 2');
  assert(saved.every((x) => x.status === 'error' && x.error!.startsWith(SHARE_READONLY)), JSON.stringify(saved));
});

Deno.test('main account (default): Ninety9 Crew in the own drive wins', () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  void acc.root.mkdir(TOP);
  assertEquals(findTop(acc).shared, false);
});

// ---------------------------------------------------------------- renames and moves from the app

Deno.test('rename from the app: by handle, links kept, bad handle is an error on that shoot only', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const first = deps(acc, [todo('s1'), todo('s2', 'Second')]);
  await runMegaFolders(first.d);
  const [a, b] = first.saved;
  const out: [string, string | null, string | null][] = [];
  const { d } = deps(acc, [], { saveOp: (op, name, err) => { out.push([op.ref, name, err]); return Promise.resolve(); } });
  const res = await runOps(acc, [
    { store: 'shoot', ref: 's1', folder_handle: a.folder_handle!, rename_to: 'Jummah / final', move_to: null },
    { store: 'shoot', ref: 'sx', folder_handle: 'gone', rename_to: 'x', move_to: null },
    { store: 'shoot', ref: 's2', folder_handle: b.folder_handle!, rename_to: '2026-12-12 Second shoot', move_to: null },
  ], d);
  assertEquals(res, 'changed 2, change errors 1');
  assertEquals(out[0], ['s1', `${RETAINERS}/IANT/2026-12/Jummah - final`, null]);
  assert(out[1][2]!.includes('not in MEGA'));
  const again = deps(acc, [todo('s1', 'IANT Jummah', 'Video', '2026-12-12', a.folder_handle)]);
  await runMegaFolders(again.d);
  assertEquals(again.saved[0].folder_url, a.folder_url);
});

Deno.test('renames and moves wait through a dry run', async () => {
  let asked = 0;
  const { d } = deps(null, [], { ops: () => { asked++; return Promise.resolve([]); } });
  await runMegaFolders(d);
  assertEquals(asked, 0, 'no login, no change');
});

Deno.test('Move to client: an _Inbox folder moves by handle to the client\'s place for its kind', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const first = deps(acc, [todo('s1', 'Event', 'Video', '2026-12-12', null, null), todo('s2', 'Headshots', 'Photo', '2026-12-14', null, null)]);
  await runMegaFolders(first.d);
  const [a, b] = first.saved;
  const out: (string | null)[] = [];
  const { d } = deps(acc, [], { saveOp: (_op, name) => { out.push(name); return Promise.resolve(); } });
  await runOps(acc, [
    { store: 'shoot', ref: 's1', folder_handle: a.folder_handle!, rename_to: null, move_to: 'Elevation', day: '2026-12-12', move_kind: 'retainer' },
    { store: 'shoot', ref: 's2', folder_handle: b.folder_handle!, rename_to: null, move_to: 'Jones', day: '2026-12-14', move_kind: 'marketplace' },
  ], d);
  assertEquals(out, [`${RETAINERS}/Elevation/2026-12/2026-12-12 Event`, 'Marketplace jobs/Jones/2026-12-14 Headshots']);
  assertEquals(under(acc, ...RET('Elevation')).map((c) => c.nodeId), [a.folder_handle]);
  assertEquals(under(acc, INBOX).length, 0);
  const again = deps(acc, [todo('s1', 'Event', 'Video', '2026-12-12', a.folder_handle, 'Elevation')]);
  await runMegaFolders(again.d);
  assertEquals(again.saved[0].folder_url, a.folder_url);
});

Deno.test('same name on another shoot gets " (2)"', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const a = deps(acc, [todo('s1')]);
  await runMegaFolders(a.d);
  const taken = a.saved[0].folder_handle!;
  const { d, saved } = deps(acc, [todo('s2')], { handleTaken: (h, id) => Promise.resolve(h === taken && id !== 's1') });
  await runMegaFolders(d);
  assertEquals(saved[0].folder_name, `${PATH} (2)`);
  assert(saved[0].folder_handle !== taken);
});

// ---------------------------------------------------------------- dry run

Deno.test('dry run when the secrets are missing: logs, writes nothing to MEGA', async () => {
  let claimedWithDry: boolean | null = null;
  const { d, saved, logs } = deps(null, [], {
    claim: (withDry) => { claimedWithDry = withDry; return Promise.resolve([todo('s1'), todo('s2', 'Wedding', 'Photo')]); },
  });
  assertEquals(await runMegaFolders(d), 'dry run: 2 job(s)');
  assertEquals(claimedWithDry, false, 'dry-run rows are not picked again in a dry run');
  assertEquals(saved.map((s) => s.status), ['dry-run', 'dry-run']);
  assert(saved.every((s) => !s.folder_url && !s.raw_url && !s.folder_handle));
  assert(logs[0][1].includes(`/${TOP}/${PATH} with Raw, Delivery`), logs[0][1]);
});

// ---------------------------------------------------------------- errors

Deno.test('an error on one shoot does not stop the others', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 }, failOn: (n) => n.includes('Broken') ? new Error('EACCESS (-11): Access violation') : null };
  const acc = account(fake);
  const { d, saved, logs } = deps(acc, [todo('s1', 'First'), todo('s2', 'Broken'), todo('s3', 'Third')]);
  assertEquals(await runMegaFolders(d), 'made 2, errors 1');
  assertEquals(saved.map((s) => [s.shoot_id, s.status]), [['s1', 'made'], ['s2', 'error'], ['s3', 'made']]);
  assert(saved[1].error!.includes('EACCESS'));
  assert(logs.some(([ok, m]) => !ok && m.includes('s2')));
  assert(acc.closed);
});

Deno.test('busy / rate limit errors are retried with back-off', async () => {
  let n = 0;
  const waits: number[] = [];
  const fake: Fake = { calls: { mkdir: 0, link: 0 }, failOn: (name) => name === 'Raw' && n++ < 2 ? new Error('ERATELIMIT (-4): You have exceeded') : null };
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

Deno.test('login failure marks new jobs with an error and hides the secrets', async () => {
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

Deno.test('top folder handle (0049): saved each logged-in run, even with nothing to make', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  await runMegaFolders(deps(acc, [todo('s1')]).d); // makes /Ninety9 Crew
  const top = findTop(acc).node!;
  const { d } = deps(acc, []);
  const got: string[] = [];
  d.saveTop = (h) => { got.push(h); return Promise.resolve(); };
  await runMegaFolders(d);
  assertEquals(got, [top.nodeId]);
  // A failing save never stops the run.
  const { d: d2 } = deps(account(fake), [todo('s9')]);
  d2.saveTop = () => Promise.reject(new Error('db down'));
  assertEquals(await runMegaFolders(d2), 'made 1, errors 0');
});
