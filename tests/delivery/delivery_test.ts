// Delivery flow rules (src/lib/delivery.ts): steps per deliverable, late in Central time,
// versions and the Deliveries groups. Run: deno test tests/delivery/
import { groupDeliveries, isLate, makingText, nextVersion, stepsFor, deliveryPath } from '../../src/lib/delivery.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

Deno.test('steps: 2 to 4 short lines, the right folder and button', () => {
  for (const k of ['raw', 'photos', 'short', 'long', 'graphics', null] as const) {
    const s = stepsFor(k);
    if (s.length < 2 || s.length > 4) throw new Error('step count ' + s.length);
    if (s.some((x) => x.length > 90)) throw new Error('long line: ' + s.find((x) => x.length > 90));
  }
  assertEquals(stepsFor('short')[0], 'Open Delivery/Video/Short form.');
  assertEquals(stepsFor(null)[0], 'Open Delivery.');
  assertEquals(stepsFor('raw')[0], 'Open Raw.');
  assertEquals(stepsFor('raw')[3].endsWith('Done uploading.'), true);
  assertEquals(stepsFor('photos')[3].endsWith('Delivered.'), true);
  assertEquals(deliveryPath('graphics'), 'Delivery/Graphics');
});

Deno.test('folder not made: plain text, with the last run when there is one', () => {
  assertEquals(makingText(null), 'Folder is being made, check back in a few minutes.');
  assertEquals(makingText('12m ago'), 'Folder is being made, check back in a few minutes. MEGA last ran 12m ago.');
});

Deno.test('late: due before today (Central), not delivered', () => {
  assertEquals(isLate('2026-12-10', 'In progress', '2026-12-11'), true);
  assertEquals(isLate('2026-12-11', 'In progress', '2026-12-11'), false); // due today is not late
  assertEquals(isLate('2026-12-10', 'Delivered', '2026-12-11'), false);
  assertEquals(isLate(null, 'Not started', '2026-12-11'), false);
});

Deno.test('version: the next delivery after changes is one up', () => {
  assertEquals(nextVersion(0, false), 1);
  assertEquals(nextVersion(1, false), 1);
  assertEquals(nextVersion(1, true), 2);
  assertEquals(nextVersion(2, true), 3);
});

Deno.test('groups: each edit once; waiting excludes my own unless ownToo; delivered this week only', () => {
  const now = Date.parse('2026-12-11T18:00:00Z');
  const E = (id: string, person_id: string, status: string, due: string | null, updated_at = '2026-12-11T10:00:00Z') => ({ id, person_id, status, due, updated_at });
  const rows = [
    E('a', 'p1', 'In review', '2026-12-09'),       // waiting (late but already sent)
    E('b', 'p1', 'In progress', '2026-12-10'),     // late
    E('c', 'p1', 'Not started', '2026-12-14'),     // in edit
    E('d', 'me', 'In review', '2026-12-12'),       // mine: in edit for a partner, waiting with ownToo
    E('e', 'p1', 'Delivered', null, '2026-12-08T10:00:00Z'), // this week
    E('f', 'p1', 'Delivered', null, '2026-11-20T10:00:00Z'), // older: hidden
    E('g', 'p2', 'In progress', null),             // no due date: in edit, last
  ];
  const ids = (x: { id: string }[]) => x.map((r) => r.id);
  const p = groupDeliveries(rows, 'me', false, '2026-12-11', now);
  assertEquals([ids(p.waiting), ids(p.late), ids(p.inEdit), ids(p.delivered)], [['a'], ['b'], ['d', 'c', 'g'], ['e']]);
  const o = groupDeliveries(rows, 'me', true, '2026-12-11', now);
  assertEquals([ids(o.waiting), ids(o.inEdit)], [['a', 'd'], ['c', 'g']]);
});
