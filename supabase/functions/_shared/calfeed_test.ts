import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { buildFeed, feedToken, fold, utc, type CalEvent } from './calfeed.ts';

const ev = (o: Partial<CalEvent> = {}): CalEvent => ({
  key: 'n9:00000000-0000-0000-0000-0000006805a4', kind: 'shoot', title: 'Acme, Inc · Video', all_day: false,
  start: '2026-12-14T14:00:00-06:00', end: '2026-12-14T16:00:00-06:00', location: '5 Oak Ave; Plano',
  description: 'Crew: Ali\nSlate: https://crewhub.ninety9studios.com/?tab=schedule&shoot=x', cancelled: false, ...o,
});

Deno.test('feed: timed event in UTC, escaped text, tag in the description', () => {
  const out = buildFeed([ev()], new Date('2026-12-13T00:00:00Z'));
  assert(out.includes('DTSTART:20261214T200000Z'));
  assert(out.includes('DTEND:20261214T220000Z'));
  assert(out.includes('SUMMARY:Acme\\, Inc · Video'));
  assert(out.includes('LOCATION:5 Oak Ave\\; Plano'));
  assert(out.replace(/\r\n /g, '').includes('[n9:00000000-0000-0000-0000-0000006805a4]'));
  assert(out.includes('UID:00000000-0000-0000-0000-0000006805a4@crewhub.ninety9studios.com'));
  assert(out.includes('STATUS:CONFIRMED'));
  assert(out.endsWith('END:VCALENDAR\r\n'));
});

Deno.test('feed: all-day, cancelled, bad rows dropped', () => {
  const out = buildFeed([
    ev({ all_day: true, start: '2026-12-15', end: '2026-12-16', cancelled: true }),
    ev({ key: 'bad' }),
    ev({ key: 'n9:00000000-0000-0000-0000-0000006805a9', start: 'soon' }),
  ]);
  assert(out.includes('DTSTART;VALUE=DATE:20261215'));
  assert(out.includes('DTEND;VALUE=DATE:20261216'));
  assert(out.includes('STATUS:CANCELLED'));
  assertEquals(out.split('BEGIN:VEVENT').length - 1, 1);
});

Deno.test('feed: no money ever (only the fields we pass)', () => {
  const out = buildFeed([ev({ description: 'Crew: Ali' })]);
  assert(!/price|deposit|\$/i.test(out));
});

Deno.test('fold: lines at most 75 bytes, multi-byte safe', () => {
  const long = 'DESCRIPTION:' + '·'.repeat(100);
  const folded = fold(long);
  for (const l of folded.split('\r\n')) assert(new TextEncoder().encode(l).length <= 75);
  assertEquals(folded.split('\r\n').map((l, i) => (i ? l.slice(1) : l)).join(''), long);
});

Deno.test('token and utc', () => {
  const t = 'a'.repeat(48);
  assertEquals(feedToken(`/functions/v1/calendar-feed/${t}.ics`), t);
  assertEquals(feedToken(`/functions/v1/calendar-feed/${t.toUpperCase()}`), t);
  assertEquals(feedToken('/functions/v1/calendar-feed/abc.ics'), null);
  assertEquals(utc('2026-07-01T09:30:00-05:00'), '20260701T143000Z');
  assertEquals(utc('nope'), null);
});
