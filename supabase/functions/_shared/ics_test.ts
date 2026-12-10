// deno test supabase/functions — calendar feed output.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { buildIcs, esc, parseTime, type CalItem } from './ics.ts';

const item = (o: Partial<CalItem>): CalItem => ({
  id: 't1', part: 'shoot', title: 'Acme promo', client: 'Acme', day: '2026-12-12', due: null,
  start_time: '6 PM', end_time: null, est_hours: 3, place: 'Deep Ellum, Dallas', updated_at: '2026-12-01T10:00:00.000Z', ...o,
});

Deno.test('parseTime', () => {
  assertEquals(parseTime('2 PM'), '140000');
  assertEquals(parseTime('2:30pm'), '143000');
  assertEquals(parseTime('12 AM'), '000000');
  assertEquals(parseTime('12 PM'), '120000');
  assertEquals(parseTime('14:00'), '140000');
  assertEquals(parseTime('evening'), null);
  assertEquals(parseTime(null), null);
});

Deno.test('esc escapes commas, semicolons, newlines', () => {
  assertEquals(esc('a,b;c\nd\\e'), 'a\\,b\\;c\\nd\\\\e');
});

Deno.test('timed shoot uses Central time and est_hours for the end', () => {
  const ics = buildIcs('Julian Reyes', [item({})]);
  assert(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert(ics.endsWith('END:VCALENDAR\r\n'));
  assert(ics.includes('TZID:America/Chicago'));
  assert(ics.includes('DTSTART;TZID=America/Chicago:20261212T180000'));
  assert(ics.includes('DTEND;TZID=America/Chicago:20261212T210000'));
  assert(ics.includes('SUMMARY:Shoot: Acme · Acme promo'));
  assert(ics.includes('LOCATION:Deep Ellum\\, Dallas'));
  assert(ics.includes('UID:t1@crewhub.ninety9studios.com'));
  assert(ics.includes('DTSTAMP:20261201T100000Z'));
});

Deno.test('edit due date is an all-day event; shoot with no time is all-day', () => {
  const ics = buildIcs('J', [
    item({ id: 'e1', part: 'edit', title: 'Acme promo – edit', day: null, due: '2026-12-31', start_time: null }),
    item({ id: 's2', start_time: 'TBD' }),
  ]);
  assert(ics.includes('SUMMARY:Edit due: Acme · Acme promo\r\n'));
  assert(ics.includes('DTSTART;VALUE=DATE:20261231'));
  assert(ics.includes('DTEND;VALUE=DATE:20270101'));
  assert(ics.includes('DTSTART;VALUE=DATE:20261212'));
});

Deno.test('items without a date are skipped; no money anywhere', () => {
  const ics = buildIcs('J', [item({ day: null })]);
  assert(!ics.includes('BEGIN:VEVENT'));
  assert(!buildIcs('J', [item({})]).includes('$'));
});
