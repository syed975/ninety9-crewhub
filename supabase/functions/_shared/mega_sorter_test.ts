// F19 folder sorter (0037): paths for both client kinds, month folders, which Delivery folder
// a ticket gets, client kind from the lead Source, owner override, moving old-layout folders,
// the worker's empty-queue exit, its run row, and that the MEGA login never reaches a log.
// Fake megajs (mega_fake.ts); no network.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { deliveryPath, deliverySlot, folderPath, MARKETPLACE, monthOf, placeOf, RETAINERS, runMegaFolders, TOP, TREE } from './mega.ts';
import { account, deps, type Fake, RET, todo, under } from './mega_fake.ts';
import { dealKind, deriveKind, isMarketplaceSource, kindUpdates, type LeadRow, matchLead, MARKETPLACE_SOURCES } from './client_kind.ts';
import { failedText, runWorker, type RunRow, type WorkerDeps } from './mega_worker.ts';
import { dispatchRequest, projectRef } from './mega_dispatch.ts';

// ---------------------------------------------------------------- paths

Deno.test('path: retainer gets a month folder, marketplace does not', () => {
  assertEquals(folderPath({ day: '2026-12-12', label: 'Jummah', client: 'IANT', client_kind: 'retainer' }), 'Retainers/IANT/2026-12/2026-12-12 Jummah');
  assertEquals(folderPath({ day: '2026-12-12', label: 'Jummah', client: 'IANT' }), 'Retainers/IANT/2026-12/2026-12-12 Jummah', 'retainer is the default');
  assertEquals(folderPath({ day: '2026-12-14', label: 'Jones – headshots (Thumbtack)', client: 'Jones Family', client_kind: 'marketplace' }),
    'Marketplace jobs/Jones Family/2026-12-14 Jones – headshots (Thumbtack)');
  assertEquals(folderPath({ day: '2026-12-14', label: 'Party', client: null, client_kind: 'marketplace' }), '_Inbox/2026-12-14 Party');
  assertEquals(folderPath({ day: '2026-12-14', label: 'Pick up gear', client: null, type: 'task' }), '_Tasks/2026-12-14 Pick up gear');
});

Deno.test('path: month folder from the date, no-date when there is none', () => {
  assertEquals(monthOf('2027-01-02'), '2027-01');
  assertEquals(monthOf(''), 'no-date');
  assertEquals(placeOf({ day: '', label: 'X', client: 'ICF' })[0], [RETAINERS, 'ICF', 'no-date']);
});

Deno.test('path: every job folder gets the same tree; tasks get none', () => {
  assertEquals([...placeOf({ day: '2026-12-12', label: 'X', client: 'ICF', type: 'edit' })[2]], [...TREE]);
  assertEquals([...placeOf({ day: '2026-12-12', label: 'X', client: 'ICF', client_kind: 'marketplace' })[2]], [...TREE]);
  assertEquals(placeOf({ day: '2026-12-12', label: 'X', type: 'task' })[2].length, 0);
});

Deno.test('marketplace client: made under Marketplace jobs/<Client> with the real client name', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [{ ...todo('s1', 'Jones – headshots', 'Photo', '2026-12-14', null, 'Jones Family'), client_kind: 'marketplace' }]);
  await runMegaFolders(d);
  assertEquals(saved[0].folder_name, 'Marketplace jobs/Jones Family/2026-12-14 Jones – headshots');
  assertEquals(under(acc, MARKETPLACE, 'Jones Family')[0].children!.map((c) => c.name), ['Raw', 'Delivery']);
});

// ---------------------------------------------------------------- deliverable mapping

Deno.test('delivery folder by ticket kind', () => {
  const cases: [string | null, string | null, string, string][] = [
    ['shoot', 'Photo', 'ICF dinner', 'Delivery/Photos'],
    ['edit', 'Editing', 'Headshots – edit', 'Delivery/Photos'],
    ['edit', 'Editing', 'Ramadan reel – edit', 'Delivery/Video/Short form'],
    ['edit', null, 'IANT TikTok cuts', 'Delivery/Video/Short form'],
    ['edit', null, '3 shorts for IG', 'Delivery/Video/Short form'],
    ['edit', 'Video', 'Gala recap – edit', 'Delivery/Video/Long form'],
    ['edit', 'Video', 'Long video for YouTube', 'Delivery/Video/Long form'],
    ['design', null, 'Event poster', 'Delivery/Graphics'],
    ['edit', null, 'Jummah flyer', 'Delivery/Graphics'],
    ['shoot', 'Photo + video', 'Wedding', 'Delivery'],
    ['shoot', 'Video', 'Jummah', 'Delivery'],
    ['edit', null, 'History night', 'Delivery'], // "story" only as a whole word
  ];
  for (const [part, kind, title, want] of cases) assertEquals(deliveryPath(deliverySlot(part, kind, title)), want, `${part} ${kind} ${title}`);
});

// ---------------------------------------------------------------- client kind

const leads: LeadRow[] = [
  { notion_id: 'L1', business: 'Islamic Association of North Texas', source: 'Referral' },
  { notion_id: 'L2', business: 'Jones Family', source: 'Thumbtack' },
  { notion_id: 'L3', business: 'Bright Smiles Dental, LLC', source: 'Google LSA' },
  { notion_id: 'L4', business: 'No Source Co', source: null },
  { notion_id: 'L5', business: 'Elevation Church Frisco', source: 'Instagram' },
  { notion_id: 'L6', business: 'Elevation Church Plano', source: 'Website' },
];
const client = (name: string, extra: Partial<Parameters<typeof deriveKind>[0]> = {}) =>
  ({ id: 'c-' + name, name, private: false, kind: null, kind_source: null, ...extra });

Deno.test('kind: marketplace sources (Zuhayr\'s list), loosely matched', () => {
  for (const s of MARKETPLACE_SOURCES) assert(isMarketplaceSource(s), s);
  assert(isMarketplaceSource('Google Local Services'));
  assert(isMarketplaceSource('gigsalad'));
  for (const s of ['Referral', 'Instagram', 'Google Profile', 'Google Ads', 'Website', 'Facebook group', 'Upwork', null]) assert(!isMarketplaceSource(s), String(s));
});

Deno.test('kind: from the matched lead\'s Source; private with no lead source is marketplace', () => {
  assertEquals(deriveKind(client('Islamic Association of North Texas'), leads), { id: 'c-Islamic Association of North Texas', kind: 'retainer', kind_source: 'notion', lead_id: 'L1', lead_match: 'exact' });
  assertEquals(deriveKind(client('jones family'), leads)?.kind, 'marketplace');
  assertEquals(deriveKind(client('Bright Smiles Dental'), leads)?.lead_match, 'exact', 'LLC and punctuation ignored');
  assertEquals(deriveKind(client('Bright Smiles Dental'), leads)?.kind, 'marketplace');
  assertEquals(deriveKind(client('No Source', { private: true }), leads), { id: 'c-No Source', kind: 'marketplace', kind_source: 'notion', lead_id: 'L4', lead_match: 'private' });
  assertEquals(deriveKind(client('Someone New', { private: true }), leads)?.kind, 'marketplace');
  assertEquals(deriveKind(client('IANT'), leads), { id: 'c-IANT', kind: 'retainer', kind_source: 'notion', lead_id: null, lead_match: 'none' });
});

Deno.test('kind: Deal type comes first, then Source, then the private flag', () => {
  const withDeal: LeadRow[] = [
    { notion_id: 'D1', business: 'Jones Family', source: 'Thumbtack', deal_type: 'Retainer' },
    { notion_id: 'D2', business: 'Masjid Al Noor', source: 'Referral', deal_type: 'One-off' },
    { notion_id: 'D3', business: 'Bright Smiles Dental', source: 'Yelp', deal_type: null },
    { notion_id: 'D4', business: 'Quiet Client', source: null, deal_type: null },
  ];
  assertEquals(deriveKind(client('Jones Family', { private: true }), withDeal)?.kind, 'retainer', 'Deal type beats a marketplace source and the private flag');
  assertEquals(deriveKind(client('Masjid Al Noor'), withDeal)?.kind, 'marketplace', 'One-off beats a retainer source');
  assertEquals(deriveKind(client('Bright Smiles Dental'), withDeal)?.kind, 'marketplace', 'no Deal type: Source');
  assertEquals(deriveKind(client('Quiet Client', { private: true }), withDeal)?.kind, 'marketplace', 'neither: private flag');
  assertEquals(deriveKind(client('Quiet Client'), withDeal)?.kind, 'retainer');
  assertEquals(deriveKind(client('Jones Family', { kind: 'marketplace', kind_source: 'owner' }), withDeal), null, 'owner still wins');
  assertEquals([dealKind('Retainer'), dealKind('One-off'), dealKind('one off'), dealKind(''), dealKind(null)], ['retainer', 'marketplace', 'marketplace', null, null]);
});

Deno.test('kind: best-effort match records how it matched; two candidates is no match', () => {
  assertEquals(matchLead('Jones', leads)?.how, 'contains');
  assertEquals(matchLead('Elevation Church', leads), null, 'Frisco and Plano both contain it');
  assertEquals(matchLead('ICF', leads), null, 'too short to guess');
});

Deno.test('kind: the owner\'s pick wins over the sync', () => {
  assertEquals(deriveKind(client('Jones Family', { kind: 'retainer', kind_source: 'owner' }), leads), null);
  const ups = kindUpdates([
    client('Jones Family', { kind: 'retainer', kind_source: 'owner' }),
    client('Islamic Association of North Texas', { kind: 'retainer', kind_source: 'notion', lead_id: 'L1', lead_match: 'exact' }),
    client('Bright Smiles Dental'),
  ], leads);
  assertEquals(ups.map((u) => [u.id, u.kind]), [['c-Bright Smiles Dental', 'marketplace']], 'owner row untouched, unchanged row skipped');
});

// ---------------------------------------------------------------- moving old-layout folders

/** An F17/F18 folder: /Ninety9 Crew/IANT/2026-12-12 IANT Jummah/01 Raw..04 Final. */
async function oldLayout(fake: Fake) {
  const acc = account(fake);
  const top = await acc.root.mkdir(TOP);
  const c = await top.mkdir('IANT');
  const job = await c.mkdir('2026-12-12 IANT Jummah');
  for (const s of ['01 Raw', '02 Selects', '03 Edits', '04 Final']) await job.mkdir(s);
  return { acc, top, job };
}

Deno.test('old layout: moved by handle into the new path; old subfolders kept, nothing deleted', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const { acc, job } = await oldLayout(fake);
  const { d, saved } = deps(acc, [{ ...todo('s1', 'IANT Jummah', 'Video', '2026-12-12', job.nodeId!), relayout: true }]);
  assertEquals(await runMegaFolders(d), 'made 1, errors 0');
  assertEquals(fake.calls.move, 1);
  assertEquals(fake.calls.deleted ?? 0, 0);
  assertEquals(under(acc, ...RET('IANT')).map((c) => c.nodeId), [job.nodeId], 'same node');
  assertEquals(under(acc, 'IANT').length, 0, 'old client folder is empty, and left in place');
  assertEquals(job.children!.map((c) => c.name), ['01 Raw', '02 Selects', '03 Edits', '04 Final', 'Raw', 'Delivery']);
  assertEquals([saved[0].folder_handle, saved[0].folder_name], [job.nodeId, 'Retainers/IANT/2026-12/2026-12-12 IANT Jummah']);
  assert(saved[0].raw_url && saved[0].delivery_url);
  // Run again: already in place, no second move.
  await runMegaFolders(deps(acc, [{ ...todo('s1', 'IANT Jummah', 'Video', '2026-12-12', job.nodeId!), relayout: true }]).d);
  assertEquals(fake.calls.move, 1);
});

Deno.test('old layout: a folder outside Ninety9 Crew is never moved; its links stay', async () => {
  const fake: Fake = { calls: { mkdir: 0, link: 0 } };
  const acc = account(fake);
  await acc.root.mkdir(TOP);
  const mine = await acc.root.mkdir('ZUHAYR');
  const { d, saved } = deps(acc, [{ ...todo('s1', 'IANT Jummah', 'Video', '2026-12-12', mine.nodeId!), relayout: true }]);
  assertEquals(await runMegaFolders(d), 'made 0, errors 1');
  assertEquals(fake.calls.move ?? 0, 0);
  assertEquals(saved[0].status, 'made', 'still made: the old links keep working');
  assert(saved[0].error!.includes('not inside'));
});

// ---------------------------------------------------------------- the worker run

function worker(over: Partial<WorkerDeps> = {}, acc = account({ calls: { mkdir: 0, link: 0 } })) {
  const lines: string[] = [], runs: RunRow[] = [];
  let logins = 0, t = 0;
  const { d } = deps(acc, [todo('s1')]);
  const { connect: _c, ...folders } = d;
  const w: WorkerDeps = {
    pending: () => Promise.resolve(1),
    login: () => { logins++; t += 42_000; return Promise.resolve(acc); },
    folders,
    saveRun: (r) => { runs.push(r); return Promise.resolve(); },
    now: () => t,
    memMb: () => 180,
    print: (l) => lines.push(l),
    ...over,
  };
  return { w, lines, runs, logins: () => logins };
}

Deno.test('worker: empty queue exits at once (no login, no run row)', async () => {
  const k = worker({ pending: () => Promise.resolve(0) });
  assertEquals(await runWorker(k.w, { email: 'zz@example.test', password: 'hunter2' }), null);
  assertEquals(k.logins(), 0);
  assertEquals(k.runs.length, 0);
});

Deno.test('worker: one login, run row with login time and memory', async () => {
  const k = worker();
  const row = await runWorker(k.w, { email: 'zz@example.test', password: 'hunter2', trigger: 'schedule' });
  assertEquals(k.logins(), 1);
  assertEquals([row!.ok, row!.login_ms, row!.mem_mb, row!.trigger, row!.message], [true, 42_000, 180, 'schedule', 'made 1, errors 0']);
  assertEquals(k.runs.length, 1);
});

Deno.test('worker: credentials never logged, even when MEGA puts them in an error', async () => {
  const k = worker({ login: () => Promise.reject(new Error('EBLOCKED for zz@example.test with password hunter2')) });
  const row = await runWorker(k.w, { email: 'zz@example.test', password: 'hunter2' });
  assertEquals(row!.ok, false);
  const all = JSON.stringify([k.lines, k.runs]);
  assert(!all.includes('hunter2') && !all.includes('zz@example.test'), all);
  assert(row!.message.startsWith('MEGA login failed'));
});

Deno.test('worker: time guard leaves the rest for the next run', async () => {
  const acc = account({ calls: { mkdir: 0, link: 0 } });
  const { d, saved } = deps(acc, [todo('s1', 'A'), todo('s2', 'B'), todo('s3', 'C')], { timeLeft: () => (saved.length >= 1 ? 10_000 : 600_000) });
  assertEquals(await runMegaFolders(d), 'made 1, errors 0, 2 for the next run');
});

Deno.test('worker: which outcomes count as failed', () => {
  assert(failedText('MEGA login failed: x'));
  assert(failedText('made 1, errors 2'));
  assert(failedText('made 0, errors 0; changed 1, change errors 1'));
  assert(!failedText('made 3, errors 0; changed 1'));
  assert(!failedText('nothing to make'));
});

// ---------------------------------------------------------------- dispatcher

Deno.test('dispatch: repository_dispatch to the repo with the project ref, token only in the header', () => {
  assertEquals(projectRef('https://oghbznqrrsslqutkgsaz.supabase.co'), 'oghbznqrrsslqutkgsaz');
  const [url, init] = dispatchRequest('https://oghbznqrrsslqutkgsaz.supabase.co', 'tok123');
  assertEquals(url, 'https://api.github.com/repos/syed975/ninety9-crewhub/dispatches');
  assertEquals(JSON.parse(String(init.body)), { event_type: 'mega-sorter', client_payload: { ref: 'oghbznqrrsslqutkgsaz' } });
  assert(!String(init.body).includes('tok123'));
});
