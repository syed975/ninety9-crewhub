// deno test: who may write to the brain. Staging is a test database, so a staging sync reads the
// brain into staging's snapshot and writes NOTHING to the brain; only prod answers/ticks go back.
// Runs scripts/brain-sync-core.mjs on a temp copy of tests/brain/fixture with a fake database.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { plan, syncOnce } from '../../scripts/brain-sync-core.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-10T22:00:00Z');

// 0039 Sales desk: one queued command (fixture row, made-up).
const CMD: Record<string, unknown> = { id: '00000000-0000-0000-0000-0000000039c1', agent: 'Email Manager', kind: 'outreach', urgent: true, status: 'queued', path: null,
  created_at: '2026-12-10T21:20:00Z', lead: null, lead_url: null,
  body: 'Zuhayr asked for an outreach push now: do your outreach step first this run, max volume within your daily caps and Rules.md' };

// A fake Management API: per-project office rows, stored hashes, and a log of every call.
function fakeDb() {
  const calls: { project: string; sql: string }[] = [];
  const hash: Record<string, string | null> = { staging: null, prod: null };
  const rows = {
    staging: { ticks: [{ task_key: 'needs:x', title: 'Seeded test tick', done: true, done_at: '2026-12-10T20:00:00Z' }],
               answers: [{ decision_key: 'package-300', decision: 'Seeded test decision', answer: 'Fake answer', answered_at: '2026-12-10T20:00:00Z' }] },
    prod: { ticks: [{ task_key: 'needs:y', title: 'Real tick', done: true, done_at: '2026-12-10T21:00:00Z' }],
            answers: [{ decision_key: 'package-300', decision: '$300 package?', answer: 'Test on 3 leads', answered_at: '2026-12-10T21:05:00Z' }] },
  } as Record<string, { ticks: unknown[]; answers: unknown[] }>;
  // Fixture rows only (made-up deal).
  const cc = {
    paygot: [{ lead_id: 'lead-1', deal: 'Fixture Dental', pay_status: 'Deposit due', amount: 450, url: 'https://www.notion.so/lead1', marked_at: '2026-12-10T21:10:00Z' }],
    todos: [{ key: 'todo:1', title: 'Pick up the gimbal', created_at: '2026-12-10T21:00:00Z', done: false }],
  };
  // 0039 Sales desk commands (empty unless a test adds CMD).
  const commands: Record<string, unknown>[] = [];
  const query = (project: string, sql: string) => {
    calls.push({ project, sql });
    // 0034: the Command tables exist on prod in this fake; staging is never asked.
    if (sql.includes('to_regclass')) return Promise.resolve([{ ok: project === 'prod' }]);
    if (sql.includes('deal_paid_marks')) return Promise.resolve([cc]);
    if (sql.includes('from public.agent_commands c')) return Promise.resolve([{ cmds: commands }]);
    if (sql.includes('json_agg')) return Promise.resolve([rows[project]]);
    if (sql.startsWith('select input_hash')) return Promise.resolve([{ input_hash: hash[project] }]);
    if (sql.includes('insert into public.brain_snapshot')) hash[project] = /'([0-9a-f]{64})'/.exec(sql)![1];
    return Promise.resolve([]);
  };
  return { calls, query, commands };
}

async function tree(dir: string, base = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, await tree(dir, rel));
    else out[rel] = await readFile(join(dir, rel), 'utf8');
  }
  return out;
}
async function copyBrain(): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-sync-test-' });
  await cp(fixture, dir, { recursive: true });
  return dir;
}
const quiet = () => {};

Deno.test('plan: only prod answers go back to the brain', () => {
  assertEquals(plan('staging'), { targets: ['staging'], writeBackFrom: null });
  assertEquals(plan('prod'), { targets: ['prod'], writeBackFrom: 'prod' });
  assertEquals(plan('both'), { targets: ['staging', 'prod'], writeBackFrom: 'prod' });
});

Deno.test('staging: snapshot goes to staging, nothing is written to the brain', async () => {
  const brain = await copyBrain();
  const before = await tree(brain);
  const db = fakeDb();
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'staging', query: db.query, now, log: quiet });
  assertEquals(r.changed, []);
  assertEquals(r.writeBack, false);
  assertEquals(await tree(brain), before); // not one file added, changed or removed
  assert(!db.calls.some((c) => /office_(answers|task_done)/.test(c.sql)), 'staging answers/ticks were read');
  assert(db.calls.every((c) => c.project === 'staging'), 'prod was touched');
  assert(db.calls.some((c) => c.sql.includes('insert into public.brain_snapshot')), 'staging snapshot not written');
  await Deno.remove(brain, { recursive: true });
});

Deno.test('prod: ticks and answers go back; an unchanged second run writes nothing', async () => {
  const brain = await copyBrain();
  const db = fakeDb();
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assertEquals(r.changed.sort(), [
    '.tools/state/crewhub-answers.json',
    '.tools/state/crewhub-paygot.json',
    '.tools/state/crewhub-task-done.json',
    '.tools/state/crewhub-todos.json',
    'Handoffs/2026-12-10 Zuhayr answered 300 package via CrewHub.md',
  ]);
  const pay = JSON.parse(await readFile(join(brain, '.tools/state/crewhub-paygot.json'), 'utf8'));
  assertEquals(pay.marks[0].lead_id, 'lead-1');
  assert(pay.note.includes('Deal Desk'));
  const todos = JSON.parse(await readFile(join(brain, '.tools/state/crewhub-todos.json'), 'utf8'));
  assertEquals(todos.todos[0].title, 'Pick up the gimbal');
  const note = await readFile(join(brain, 'Handoffs/2026-12-10 Zuhayr answered 300 package via CrewHub.md'), 'utf8');
  assert(note.includes('to: Chief of Staff') && note.includes('Test on 3 leads'));
  const again = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assertEquals(again.skipped, true);
  await Deno.remove(brain, { recursive: true });
});

Deno.test('both: answers are read from prod only, never staging', async () => {
  const brain = await copyBrain();
  const db = fakeDb();
  await syncOnce({ brain, sha: 'abc1234', target: 'both', query: db.query, now, log: quiet });
  assert(!db.calls.some((c) => c.project === 'staging' && /office_(answers|task_done)/.test(c.sql)), 'staging answers were read');
  const state = JSON.parse(await readFile(join(brain, '.tools/state/crewhub-answers.json'), 'utf8'));
  assertEquals(state.answers.map((a: { answer: string }) => a.answer), ['Test on 3 leads']);
  const all = Object.values(await tree(brain)).join('\n');
  assert(!all.includes('Fake answer') && !all.includes('Seeded test tick'), 'staging data reached the brain');
  assertEquals(db.calls.filter((c) => c.sql.includes('insert into public.brain_snapshot')).map((c) => c.project).sort(), ['prod', 'staging']);
  await Deno.remove(brain, { recursive: true });
});

Deno.test('Sales desk: a queued command becomes a handoff to its agent; done in the note → done in the app', async () => {
  const brain = await copyBrain();
  const db = fakeDb();
  db.commands.push({ ...CMD });
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  const rel = 'Handoffs/2026-12-10 Slate outreach Zuhayr asked for an outreach push now do (Email Manager).md';
  assert(r.changed.includes(rel), 'no handoff: ' + r.changed.join(', '));
  const note = await readFile(join(brain, rel), 'utf8');
  assert(note.startsWith('---\nto: Email Manager\nfrom: Zuhayr (via Slate)\nstatus: open\ndate: 2026-12-10\n'), note);
  assert(note.includes('max volume within your daily caps') && note.includes('Urgent:** yes'));
  const up = db.calls.find((c) => c.sql.includes("set status = 'exported'"));
  assert(up && up.project === 'prod' && up.sql.includes(rel));
  // The agent closes it; the next run marks the command done and writes no new note.
  db.commands[0] = { ...db.commands[0], status: 'exported', path: rel };
  await Deno.writeTextFile(join(brain, rel), note.replace('status: open', 'status: done'));
  const r2 = await syncOnce({ brain, sha: 'def5678', target: 'prod', query: db.query, now, log: quiet });
  assert(!r2.changed.some((x) => x.includes(' Slate ')), 'wrote a second note');
  assert(db.calls.some((c) => c.sql.includes("set status = 'done'") && c.sql.includes('0000000039c1')));
  // Staging never exports commands.
  const b2 = await copyBrain();
  const db2 = fakeDb();
  db2.commands.push({ ...CMD });
  const r3 = await syncOnce({ brain: b2, sha: 'abc1234', target: 'staging', query: db2.query, now, log: quiet });
  assertEquals(r3.changed, []);
  assert(!db2.calls.some((c) => c.sql.includes('agent_commands')));
  await Deno.remove(brain, { recursive: true });
  await Deno.remove(b2, { recursive: true });
});

Deno.test('Sales desk: an exported note missing from the brain is written again', async () => {
  const brain = await copyBrain();
  const db = fakeDb();
  const rel = 'Handoffs/2026-12-10 Slate command Lost note (Deal Desk).md';
  db.commands[0] = { ...CMD, agent: 'Deal Desk', kind: 'command', status: 'exported', path: rel, body: 'Lost note' };
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assert(r.changed.includes(rel));
  assert((await readFile(join(brain, rel), 'utf8')).includes('to: Deal Desk'));
  await Deno.remove(brain, { recursive: true });
});

Deno.test('calendar file: unchanged events still refresh as_of after 2 h (the Remote helper skips it after 6 h)', async () => {
  const brain = await copyBrain();
  const db = fakeDb();
  const query = (project: string, sql: string) => sql.includes("'public.cal_events'") ? Promise.resolve([{ ok: true }])
    : sql.includes('cal_events(60)') ? Promise.resolve([{ e: [] }]) : db.query(project, sql);
  const file = '.tools/state/calendar-sync.json';
  const run = async (hours: number) => (await syncOnce({ brain, sha: 'abc1234', target: 'prod', query,
    now: new Date(now.getTime() + hours * 3600e3), log: quiet })).changed.includes(file);
  assertEquals([await run(0), await run(1), await run(3)], [true, false, true]);
  await Deno.remove(brain, { recursive: true });
});

Deno.test('F65 health beats: every run (skipped ones too) beats brain_sync; prod also sends the calendar file age', async () => {
  const brain = await copyBrain();
  const db = fakeDb();
  const beats: string[] = [];
  const query = (project: string, sql: string) => {
    if (sql.includes("'public.health_beat'")) return Promise.resolve([{ ok: true }]);
    if (sql.includes('public.health_beat(')) { beats.push(`${project}: ${sql}`); return Promise.resolve([]); }
    if (sql.includes("'public.cal_events'")) return Promise.resolve([{ ok: true }]);
    if (sql.includes('cal_events(60)')) return Promise.resolve([{ e: [] }]);
    return db.query(project, sql);
  };
  await syncOnce({ brain, sha: 'abc1234', target: 'both', query, now, log: quiet });
  const again = await syncOnce({ brain, sha: 'abc1234', target: 'both', query, now, log: quiet });
  assertEquals(again.skipped, true);
  assertEquals(beats.filter((b) => b.startsWith('staging:')).length, 2);
  assert(beats.filter((b) => b.startsWith('staging:')).every((b) => !b.includes('calendar_export')), 'staging got the calendar beat');
  assertEquals(beats.filter((b) => b.startsWith('prod:') && b.includes("health_beat('calendar_export', '" + now.toISOString() + "'")).length, 2);
  // An old database without health_beat: no beat, the run still works.
  const db2 = fakeDb();
  const r = await syncOnce({ brain: await copyBrain(), sha: 'abc1234', target: 'prod', query: db2.query, now, log: quiet });
  assertEquals(r.skipped, false);
  assert(!db2.calls.some((c) => c.sql.includes('public.health_beat(')));
  await Deno.remove(brain, { recursive: true });
});
