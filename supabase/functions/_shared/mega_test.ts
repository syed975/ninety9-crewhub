// MEGA folders (0035): naming, idempotency, dry run, and one bad shoot not stopping the rest.
// Uses a fake megajs account (no network; mega.nz is never called).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { clean, clientFolder, type Deps, EDIT_SUBFOLDERS, findTop, folderName, INBOX, MAX_NAME, runOps, SHARE_READONLY, TASKS, type MegaAccount, type MegaNode, type Result, runMegaFolders, SUBFOLDERS, type Todo, TOP, withRetry } from './mega.ts';

// ---------------------------------------------------------------- fake megajs

let seq = 0;
interface Fake { calls: { mkdir: number; link: number }; failOn?: (name: string) => Error | null; readOnly?: Set<MegaNode> }
function node(fake: Fake, files: Record<string, MegaNode>, name: string | null, parent?: MegaNode): MegaNode {
  const n: MegaNode = {
    nodeId: 'h' + (++seq), name, directory: true, children: [], parent,
    mkdir(child: string) {
      if (fake.readOnly?.has(n)) return Promise.reject(new Error('EACCESS (-11): Access violation'));
      const err = fake.failOn?.(child);
      if (err) return Promise.reject(err);
      fake.calls.mkdir++;
      const c = node(fake, files, child, n);
      if (fake.readOnly?.has(n)) fake.readOnly.add(c);
      n.children!.push(c);
      return Promise.resolve(c);
    },
    moveTo(t: MegaNode) { return Promise.resolve(t); },
    rename(to: string) { n.name = to; return Promise.resolve(); },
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

const todo = (id: string, label = 'IANT Jummah', kind = 'Video', day = '2026-12-12', handle: string | null = null, client: string | null = 'IANT'): Todo =>
  ({ shoot_id: id, day, label, kind, status: 'queued', folder_handle: handle, final_handle: null, client });
/** The shoot folders under /Ninety9 Crew/<client>. */
const under = (acc: MegaAccount, client = 'IANT') =>
  acc.root.children!.find((c) => c.name === TOP)!.children!.find((c) => c.name === client)?.children ?? [];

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

Deno.test('client first: /Ninety9 Crew/<Client>/<date> <Shoot>, 4 subfolders and 2 links', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const { d, saved } = deps(acc, [todo('s1')]);
  const out = await runMegaFolders(d);
  assertEquals(out, 'made 1, errors 0');
  const top = acc.root.children!.find((c) => c.name === TOP)!;
  assertEquals(top.children!.map((c) => c.name), ['IANT']);
  const shoot = under(acc)[0];
  assertEquals(shoot.name, '2026-12-12 IANT Jummah');
  assertEquals(saved[0].folder_name, 'IANT/2026-12-12 IANT Jummah');
  assertEquals(shoot.children!.map((c) => c.name), [...SUBFOLDERS]);
  assertEquals(saved[0].status, 'made');
  assertEquals(saved[0].folder_url, `https://mega.nz/folder/${shoot.nodeId}#key`);
  assertEquals(saved[0].final_handle, shoot.children![3].nodeId);
  assert(saved[0].final_url!.includes(shoot.children![3].nodeId!));
  assertEquals(fake.calls.mkdir, 7); // top, client, shoot, 4 subfolders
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
  assertEquals(under(acc).length, 1);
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
  assertEquals(under(acc).length, 1);
});

Deno.test('renamed or moved inside MEGA: same node, same links, no new folder', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const first = deps(acc, [todo('s1')]);
  await runMegaFolders(first.d);
  const { folder_handle: handle, folder_url: url, final_url: fin } = first.saved[0];
  // Zuhayr renames it and drags it into another client's folder in the MEGA app.
  const shoot = acc.files[handle!];
  const other = await acc.root.children!.find((c) => c.name === TOP)!.mkdir('Elevation');
  shoot.parent!.children = shoot.parent!.children!.filter((c) => c !== shoot);
  shoot.name = '2026-12-12 Jummah final cut'; shoot.parent = other; other.children!.push(shoot);
  const before = fake.calls.mkdir;
  const { d, saved } = deps(acc, [todo('s1', 'IANT Jummah', 'Video', '2026-12-12', handle)]);
  await runMegaFolders(d);
  assertEquals(fake.calls.mkdir, before, 'nothing new made');
  assertEquals([saved[0].folder_handle, saved[0].folder_url, saved[0].final_url], [handle, url, fin]);
  assertEquals(saved[0].folder_name, 'Elevation/2026-12-12 Jummah final cut');
});

Deno.test('no client: _Inbox; private clients use what mega_claim sends', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [todo('s1', 'Event photos', 'Photo', '2026-12-13', null, null), todo('s2', 'Wedding photos', 'Photo', '2026-12-26', null, 'Private clients')]);
  await runMegaFolders(d);
  assertEquals(saved.map((x) => x.folder_name), ['_Inbox/2026-12-13 Event photos', 'Private clients/2026-12-26 Wedding photos']);
});

Deno.test('edit-only ticket: <Client>/<date> <Project> - Edit with 03 Edits and 04 Final; links to both', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [{ ...todo('j1', 'Ramadan reel', 'Editing', '2026-12-15', null, 'ICF'), type: 'edit', store: 'job' }]);
  await runMegaFolders(d);
  const job = under(acc, 'ICF')[0];
  assertEquals(job.name, '2026-12-15 Ramadan reel - Edit');
  assertEquals(job.children!.map((c) => c.name), [...EDIT_SUBFOLDERS]);
  assertEquals([saved[0].store, saved[0].folder_name], ['job', 'ICF/2026-12-15 Ramadan reel - Edit']);
  assert(saved[0].edits_url!.includes(job.children![0].nodeId!));
  assert(saved[0].final_url!.includes(job.children![1].nodeId!));
});

Deno.test('task with a folder: _Tasks/<date> <title>, no subfolders', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [{ ...todo('k1', 'Pick up gear', 'Task', '2026-12-12', null, null), type: 'task', store: 'job' }]);
  await runMegaFolders(d);
  const job = under(acc, TASKS)[0];
  assertEquals([job.name, job.children!.length], ['2026-12-12 Pick up gear', 0]);
  assertEquals([saved[0].folder_name, saved[0].edits_url, saved[0].final_url], ['_Tasks/2026-12-12 Pick up gear', null, null]);
});

Deno.test('sortable names: ISO date first, 01-04 subfolders in order', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  await runMegaFolders(deps(acc, [todo('s1', 'B', 'Video', '2026-12-20'), todo('s2', 'A', 'Video', '2026-12-03'), todo('s3', 'C', 'Video', '2027-01-02')]).d);
  const names = under(acc).map((c) => c.name!);
  assertEquals([...names].sort(), ['2026-12-03 A', '2026-12-20 B', '2027-01-02 C']);
  assertEquals(under(acc)[0].children!.map((c) => c.name), ['01 Raw', '02 Selects', '03 Edits', '04 Final']);
});

// ---------------------------------------------------------------- helper account (option B)

/** Zuhayr's main account owns /Ninety9 Crew and shares it with the helper: a share root has no parent. */
function helperAccount(fake: Fake, writable: boolean) {
  const acc = account(fake);
  const share = node(fake, acc.files, TOP); // incoming share: not under the helper's Cloud Drive
  const client = node(fake, acc.files, 'IANT', share); share.children!.push(client);
  if (!writable) fake.readOnly = new Set([share, client]);
  return { acc, share };
}

Deno.test('option B: finds Ninety9 Crew in the helper\'s incoming shares and makes everything inside it', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const { acc, share } = helperAccount(fake, true);
  assertEquals(findTop(acc), { node: share, shared: true });
  const { d, saved } = deps(acc, [todo('s1')]);
  assertEquals(await runMegaFolders(d), 'made 1, errors 0');
  assertEquals(acc.root.children!.length, 0, 'nothing made in the helper\'s own drive');
  assertEquals(share.children!.find((c) => c.name === 'IANT')!.children![0].name, '2026-12-12 IANT Jummah');
  assertEquals(saved[0].folder_name, 'IANT/2026-12-12 IANT Jummah');
});

Deno.test('option B, read-only share: a clear error on every job, nothing made in the own drive', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const { acc } = helperAccount(fake, false);
  const { d, saved } = deps(acc, [todo('s1'), todo('s2', 'Other', 'Video', '2026-12-13', null, 'ICF')]);
  assertEquals(await runMegaFolders(d), 'made 0, errors 2');
  assert(saved.every((x) => x.status === 'error' && x.error!.startsWith(SHARE_READONLY)), JSON.stringify(saved));
  assertEquals(acc.root.children!.length, 0);
});

Deno.test('option A: Ninety9 Crew in the account\'s own drive wins', () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  void acc.root.mkdir(TOP);
  assertEquals(findTop(acc).shared, false);
});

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
  assertEquals(out[0], ['s1', 'IANT/Jummah - final', null]);
  assert(out[1][2]!.includes('not in MEGA'));
  assertEquals(acc.files[a.folder_handle!].name, 'Jummah - final');
  // The renamed folder keeps its handle and links on the next run.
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

Deno.test('Move to client: _Inbox folder moves by handle, links and handle kept', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const first = deps(acc, [todo('s1', 'Event', 'Video', '2026-12-12', null, null)]);
  await runMegaFolders(first.d);
  const a = first.saved[0];
  assertEquals(a.folder_name, '_Inbox/2026-12-12 Event');
  const out: (string | null)[] = [];
  const { d } = deps(acc, [], { saveOp: (_op, name) => { out.push(name); return Promise.resolve(); } });
  await runOps(acc, [{ store: 'shoot', ref: 's1', folder_handle: a.folder_handle!, rename_to: null, move_to: 'Elevation' }], d);
  assertEquals(out, ['Elevation/2026-12-12 Event']);
  assertEquals(under(acc, 'Elevation').map((c) => c.nodeId), [a.folder_handle]);
  assertEquals(under(acc, INBOX).length, 0);
  const again = deps(acc, [todo('s1', 'Event', 'Video', '2026-12-12', a.folder_handle, null)]);
  await runMegaFolders(again.d);
  assertEquals([again.saved[0].folder_url, again.saved[0].folder_name], [a.folder_url, 'Elevation/2026-12-12 Event']);
});

Deno.test('same name on another shoot gets " (2)"', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  const a = deps(acc, [todo('s1')]);
  await runMegaFolders(a.d);
  const taken = a.saved[0].folder_handle!;
  const { d, saved } = deps(acc, [todo('s2')], { handleTaken: (h, id) => Promise.resolve(h === taken && id !== 's1') });
  await runMegaFolders(d);
  assertEquals(saved[0].folder_name, 'IANT/2026-12-12 IANT Jummah (2)');
  assert(saved[0].folder_handle !== taken);
});

// ---------------------------------------------------------------- dry run

Deno.test('dry run when the secrets are missing: logs, writes nothing to MEGA', async () => {
  let claimedWithDry: boolean | null = null;
  const { d, saved, logs } = deps(null, [todo('s1'), todo('s2', 'Wedding', 'Photo')], {
    claim: (withDry) => { claimedWithDry = withDry; return Promise.resolve([todo('s1'), todo('s2', 'Wedding', 'Photo')]); },
  });
  const out = await runMegaFolders(d);
  assertEquals(out, 'dry run: 2 job(s)');
  assertEquals(claimedWithDry, false, 'dry-run rows are not picked again in a dry run');
  assertEquals(saved.map((s) => s.status), ['dry-run', 'dry-run']);
  assert(saved.every((s) => !s.folder_url && !s.final_url && !s.folder_handle));
  assert(logs[0][1].includes(`/${TOP}/IANT/2026-12-12 IANT Jummah/`), logs[0][1]);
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
