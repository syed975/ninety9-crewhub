// deno test: F38 (0056) brain-sync parts. S4 follow-up list file (prod only, grouped by agent,
// no money) and S5 team last-log (today's and yesterday's Logs/ → one status row per role).
// Runs scripts/brain-sync-core.mjs on a temp copy of tests/brain/fixture with a fake database.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { syncOnce } from '../../scripts/brain-sync-core.mjs';
import { followupsFile, logDays, teamStatusRows } from '../../scripts/brain-team.mjs';
import { lastLogs } from '../../scripts/brain-snapshot.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-10T22:00:00Z'); // 4 PM Central
const quiet = () => {};
// Fixture rows only (made-up leads).
const DUE = [
  { agent: 'Email Manager', owner_chat: 'Email Manager', lead_id: 'lead-1', business: 'Fixture Dental', follow_up: '2026-12-09', days_late: 1,
    stage: 6, status: 'Contacted', deal_stage: null, next_move: 'Day 3 follow-up', url: 'https://www.notion.so/lead1' },
  { agent: 'Unassigned', owner_chat: null, lead_id: 'lead-2', business: 'Fixture Gym', follow_up: '2026-12-10', days_late: 0,
    stage: 5, status: 'Contacted', deal_stage: null, next_move: null, url: 'https://www.notion.so/lead2' },
];

async function copyBrain(): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-team-test-' });
  await cp(fixture, dir, { recursive: true });
  return dir;
}

function fakeDb(opts: { f38: boolean; fuOn: boolean; logOn: boolean }) {
  const calls: { project: string; sql: string }[] = [];
  const query = (project: string, sql: string) => {
    calls.push({ project, sql });
    if (sql.includes("to_regproc('public.followups_due')")) return Promise.resolve([{ ok: opts.f38 }]);
    if (sql.includes('to_regclass') || sql.includes('to_regproc')) return Promise.resolve([{ ok: false }]);
    if (sql.includes("ap_on('followup_list')")) return Promise.resolve([{ fu_on: opts.fuOn, log_on: opts.logOn, followups: DUE }]);
    if (sql.includes('agent_feed_import')) return Promise.resolve([{ r: { added: 1 } }]);
    if (sql.includes('json_agg')) return Promise.resolve([{ ticks: [], answers: [] }]);
    return Promise.resolve([]);
  };
  return { calls, query };
}

Deno.test('S5: newest log per role from today and yesterday only, one status row each', async () => {
  const brain = await copyBrain();
  await writeFile(join(brain, 'Logs/2026-12-09.md'), '# 2026-12-09\n\n## Researcher, 7:00 AM\n- Did a round.\n');
  await writeFile(join(brain, 'Logs/2026-12-01.md'), '# old\n\n## Old Role, 7:00 AM\n- Long ago.\n');
  assertEquals(logDays(now), ['2026-12-09', '2026-12-10']);
  const rows = teamStatusRows(await lastLogs(brain, logDays(now)));
  const deal = rows.find((r) => r.agent === 'Deal Desk')!;
  assertEquals(deal.kind, 'status');
  assertEquals(deal.ref, 'lastlog:Deal Desk');
  assert(deal.title.startsWith('Last log 2:30 PM'), deal.title);
  assertEquals(new Date(deal.at).toISOString(), '2026-12-10T20:30:00.000Z');
  assert(rows.some((r) => r.agent === 'Researcher'), 'yesterday missing');
  assert(!rows.some((r) => r.agent === 'Old Role'), 'older log read');
  assert(rows.every((r) => r.v === 1 && r.title.length <= 200));
  await Deno.remove(brain, { recursive: true });
});

Deno.test('S4: the file groups by agent and carries no money', () => {
  const f = followupsFile(DUE, now);
  assertEquals(Object.keys(f.agents).sort(), ['Email Manager', 'Unassigned']);
  assertEquals(f.count, 2);
  assertEquals(f.day, '2026-12-10');
  assert(!/job_value|collected|deposit|\$/.test(JSON.stringify(f)));
  const off = followupsFile(DUE, now, false);
  assertEquals(off.agents, {});
  assertEquals(off.on, false);
});

Deno.test('prod: follow-up file written and team last-log imported; switches respected', async () => {
  const brain = await copyBrain();
  const db = fakeDb({ f38: true, fuOn: true, logOn: true });
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assert(r.changed.includes('.tools/state/followups-due.json'), r.changed.join(', '));
  const f = JSON.parse(await readFile(join(brain, '.tools/state/followups-due.json'), 'utf8'));
  assertEquals(f.agents['Email Manager'][0].business, 'Fixture Dental');
  const imp = db.calls.find((c) => c.sql.includes('agent_feed_import'));
  assert(imp && imp.project === 'prod' && imp.sql.includes('lastlog:Deal Desk'));
  assert(db.calls.some((c) => c.sql.includes("autopilot_ran('team_last_log'")));
  await Deno.remove(brain, { recursive: true });

  // Last-log off: no import. List off: an "off" file so no chat reads a stale list.
  const b2 = await copyBrain();
  const db2 = fakeDb({ f38: true, fuOn: false, logOn: false });
  await syncOnce({ brain: b2, sha: 'abc1234', target: 'prod', query: db2.query, now, log: quiet });
  assert(!db2.calls.some((c) => c.sql.includes('agent_feed_import')));
  assertEquals(JSON.parse(await readFile(join(b2, '.tools/state/followups-due.json'), 'utf8')).on, false);
  await Deno.remove(b2, { recursive: true });
});

Deno.test('staging and pre-0056 databases: no follow-up file, no last-log import', async () => {
  for (const [target, f38] of [['staging', true], ['prod', false]] as const) {
    const brain = await copyBrain();
    const db = fakeDb({ f38, fuOn: true, logOn: true });
    const r = await syncOnce({ brain, sha: 'abc1234', target, query: db.query, now, log: quiet });
    assert(!r.changed.includes('.tools/state/followups-due.json'));
    assert(!db.calls.some((c) => c.sql.includes('agent_feed_import') || c.sql.includes('followups_due() f')));
    await Deno.remove(brain, { recursive: true });
  }
});
