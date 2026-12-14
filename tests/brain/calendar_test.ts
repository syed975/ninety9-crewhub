import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { calendarFile } from '../../scripts/brain-calendar.mjs';

const good = {
  key: 'n9:00000000-0000-0000-0000-0000006805a4', kind: 'shoot', title: 'Acme · Video', all_day: false,
  start: '2026-12-14T14:00:00-06:00', end: '2026-12-14T16:00:00-06:00', location: '5 Oak Ave',
  description: 'Crew: Ali', cancelled: false, updated: '2026-12-13T00:00:00Z', price: 900,
};

Deno.test('calendar file: good rows kept, bad keys and times dropped, no extra fields', () => {
  const f = calendarFile([
    good,
    { ...good, key: 'shoot:1' },
    { ...good, key: 'n9:00000000-0000-0000-0000-0000006805a9', start: 'tomorrow' },
    { ...good, key: 'n9:00000000-0000-0000-0000-0000006800e2', kind: 'meeting', all_day: true, start: '2026-12-15', end: '2026-12-16', cancelled: true },
  ], new Date('2026-12-13T20:00:00Z'));
  assertEquals(f.as_of, '2026-12-13T20:00:00.000Z');
  assertEquals(f.events.length, 2);
  assertEquals(Object.keys(f.events[0]).sort(), ['all_day', 'cancelled', 'description', 'end', 'key', 'kind', 'location', 'start', 'title']);
  assertEquals(JSON.stringify(f).includes('900'), false);
  assertEquals(f.events[1].cancelled, true);
  assertEquals(f.events[1].kind, 'meeting');
});

Deno.test('calendar file: not an array → empty list', () => {
  assertEquals(calendarFile(null).events, []);
});
