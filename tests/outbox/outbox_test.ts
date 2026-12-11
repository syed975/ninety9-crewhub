// Offline queue (src/lib/outbox-core.ts) and edit versions (src/lib/versions.ts).
// Run: deno test --node-modules-dir=none tests/
import { clockAfter, isNetworkError, replay, replayMessage, type Op, type SendResult } from '../../src/lib/outbox-core.ts';
import { versionsOf } from '../../src/lib/versions.ts';

// No outside test library (CI has no network for jsr); a deep-equal through JSON is enough here.
function assertEquals(a: unknown, b: unknown): void {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`expected ${y}\n     got ${x}`);
}

const op = (id: string, kind: Op['kind'], person = 'a', at = '2026-12-10T15:00:00Z'): Op => ({ id, kind, person, at });

Deno.test('replay sends in order and keeps the rest after a network failure', async () => {
  const q = [op('1', 'clock_in'), op('2', 'check_in'), op('3', 'confirm'), op('4', 'clock_out')];
  const seen: string[] = [];
  const r = await replay(q, 'a', (o): Promise<SendResult> => {
    seen.push(o.id);
    return Promise.resolve(o.id === '3' ? { offline: true } : { ok: true });
  });
  assertEquals(seen, ['1', '2', '3']);
  assertEquals(r.sent.map((o) => o.id), ['1', '2']);
  assertEquals(r.left.map((o) => o.id), ['3', '4']);
});

Deno.test('replay drops what the server refuses and keeps going', async () => {
  const q = [op('1', 'clock_in'), op('2', 'clock_out')];
  const r = await replay(q, 'a', (o) => Promise.resolve(o.id === '1' ? { error: 'ALREADY_CLOCKED_IN' } : { ok: true }));
  assertEquals(r.failed.map((f) => f.op.id), ['1']);
  assertEquals(r.sent.map((o) => o.id), ['2']);
  assertEquals(r.left, []);
  assertEquals(replayMessage(r, () => 'You are already clocked in.'), 'Clock out sent. Clock in not sent: You are already clocked in.');
});

Deno.test('replay leaves other people\'s actions alone', async () => {
  const q = [op('1', 'clock_in', 'b'), op('2', 'confirm', 'a')];
  const r = await replay(q, 'a', () => Promise.resolve({ ok: true }));
  assertEquals(r.sent.map((o) => o.id), ['2']);
  assertEquals(r.left.map((o) => o.id), ['1']);
});

Deno.test('replaying twice with the same ids sends the same ids (server dedupes)', async () => {
  const q = [op('x1', 'clock_in'), op('x2', 'clock_out')];
  const ids: string[] = [];
  const send = (o: Op) => { ids.push(o.id); return Promise.resolve({ ok: true } as SendResult); };
  await replay(q, 'a', send);
  await replay(q, 'a', send);
  assertEquals(ids, ['x1', 'x2', 'x1', 'x2']);
});

Deno.test('network errors vs server errors', () => {
  assertEquals(isNetworkError({ message: 'TypeError: Failed to fetch', code: '' }, true), true);
  assertEquals(isNetworkError({ message: 'Load failed' }, true), true);
  assertEquals(isNetworkError({ message: 'NOT_CLOCKED_IN', code: 'P0001' }, true), false);
  assertEquals(isNetworkError({ message: 'anything' }, false), true);
  assertEquals(isNetworkError(null, false), false);
});

Deno.test('clockAfter applies queued clock in and out', () => {
  const tin = { ...op('c1', 'clock_in', 'a', '2026-12-10T14:00:00Z'), ticket: 't1' };
  assertEquals(clockAfter(null, [tin], 'a'), { id: 'c1', ticket_id: 't1', started_at: '2026-12-10T14:00:00Z', note: null, pending: true });
  assertEquals(clockAfter(null, [tin, op('c2', 'clock_out')], 'a'), null);
  const running = { id: 'srv', ticket_id: null, started_at: '2026-12-10T13:00:00Z', note: null };
  assertEquals(clockAfter(running, [tin], 'a'), running); // already running: the queued clock in will be refused
  assertEquals(clockAfter(running, [op('o', 'clock_out', 'b')], 'a'), running);
});

Deno.test('edit versions: each send is a round, approve marks its round', () => {
  const r = (id: string, decision: 'sent' | 'approved' | 'changes', at: string) => ({ id, edit_id: 'e', decision, at });
  const v = versionsOf([
    r('a', 'sent', '2026-12-01T10:00:00Z'), r('b', 'changes', '2026-12-02T10:00:00Z'),
    r('c', 'sent', '2026-12-03T10:00:00Z'), r('d', 'approved', '2026-12-04T10:00:00Z'),
  ].reverse());
  assertEquals(v.current, 2);
  assertEquals(v.approved, 2);
  assertEquals([...v.of.entries()], [['a', 1], ['b', 1], ['c', 2], ['d', 2]]);
  assertEquals(versionsOf([]).current, 0);
  assertEquals(versionsOf([r('x', 'approved', '2026-12-01T10:00:00Z')]).approved, 1);
});
