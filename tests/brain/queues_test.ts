// deno test: F43 (0059) agent queue file (.tools/state/agent-queues.json), prod only.
// Runs scripts/brain-sync-core.mjs on a temp copy of tests/brain/fixture with a fake database.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { syncOnce } from '../../scripts/brain-sync-core.mjs';
import { queuesFile } from '../../scripts/brain-queues.mjs';

const fixture = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-10T22:00:00Z');
const quiet = () => {};
// Fixture rows only (made-up leads).
const Q = {
  'Email Manager': {
    agent_id: '00000000-0000-0000-0000-000000000e01',
    commands: [{ id: '00000000-0000-0000-0000-0000000059c1', kind: 'command', body: 'Follow up the gyms  today', urgent: true, status: 'queued',
      created_at: '2026-12-10T21:00:00Z', handoff: null, lead: null, lead_url: 'javascript:alert(1)' }],
    followups: [{ lead_id: 'lead-1', business: 'Fixture Dental', follow_up: '2026-12-09', days_late: 1, status: 'Contacted', deal_stage: null,
      next_move: 'Day 3 follow-up', url: 'https://www.notion.so/lead1' }],
    pipeline: [{ key: 'l:lead1', lead_id: 'lead-1', client: 'Fixture Dental', stage: 2, stage_name: 'Contacted / Replied', what: 'Reply to them',
      stuck: 'Reply waiting on us 2 days', since: '2026-12-08T15:00:00Z', url: 'https://www.notion.so/lead1', niche: 'Dental', source: 'Cold email or DM' }],
  },
  'Researcher': { agent_id: '00000000-0000-0000-0000-000000000e02', commands: [], followups: [], pipeline: [] },
};

function fakeDb(has: boolean) {
  const calls: { project: string; sql: string }[] = [];
  const query = (project: string, sql: string) => {
    calls.push({ project, sql });
    if (sql.includes("to_regproc('public.agent_queues_export')")) return Promise.resolve([{ ok: has }]);
    if (sql.includes('to_regclass') || sql.includes('to_regproc')) return Promise.resolve([{ ok: false }]);
    if (sql.includes('agent_queues_export()')) return Promise.resolve([{ q: Q }]);
    if (sql.includes('json_agg')) return Promise.resolve([{ ticks: [], answers: [] }]);
    return Promise.resolve([]);
  };
  return { calls, query };
}
async function copyBrain(): Promise<string> {
  const dir = await Deno.makeTempDir({ dir: '/tmp', prefix: 'brain-queues-test-' });
  await cp(fixture, dir, { recursive: true });
  return dir;
}

Deno.test('queues: one key per agent with commands, followups, pipeline; no ids or unsafe links', () => {
  // deno-lint-ignore no-explicit-any
  const f = queuesFile(Q) as Record<string, any>;
  assertEquals(Object.keys(f), ['Email Manager', 'Researcher']);
  assertEquals(Object.keys(f['Email Manager']), ['commands', 'followups', 'pipeline']);
  assertEquals(f['Email Manager'].commands[0].body, 'Follow up the gyms today');
  assertEquals(f['Email Manager'].commands[0].lead_url, null);
  assertEquals(f['Email Manager'].pipeline[0].what, 'Reply to them');
  assertEquals(f.Researcher, { commands: [], followups: [], pipeline: [] });
  assert(!/agent_id|job_value|collected|deposit/.test(JSON.stringify(f)));
  assertEquals(queuesFile(null), {});
  assertEquals(queuesFile([1, 2]), {});
});

Deno.test('prod: agent-queues.json written; a second unchanged run writes nothing', async () => {
  const brain = await copyBrain();
  const db = fakeDb(true);
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: db.query, now, log: quiet });
  assert(r.changed.includes('.tools/state/agent-queues.json'), r.changed.join(', '));
  const f = JSON.parse(await readFile(join(brain, '.tools/state/agent-queues.json'), 'utf8'));
  assertEquals(f['Email Manager'].followups[0].business, 'Fixture Dental');
  const r2 = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: fakeDb(true).query, now, log: quiet });
  assert(!r2.changed.includes('.tools/state/agent-queues.json'));
  await Deno.remove(brain, { recursive: true });
});

Deno.test('staging and pre-0059 databases: no queue file, no queue query', async () => {
  const brain = await copyBrain();
  const st = fakeDb(true);
  const r = await syncOnce({ brain, sha: 'abc1234', target: 'staging', query: st.query, now, log: quiet });
  assert(!r.changed.includes('.tools/state/agent-queues.json'));
  assert(!st.calls.some((c) => c.sql.includes('agent_queues_export')));
  const old = fakeDb(false);
  const r2 = await syncOnce({ brain, sha: 'abc1234', target: 'prod', query: old.query, now, log: quiet });
  assert(!r2.changed.includes('.tools/state/agent-queues.json'));
  assert(!old.calls.some((c) => c.sql.includes('agent_queues_export()')));
  await Deno.remove(brain, { recursive: true });
});
