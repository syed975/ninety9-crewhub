// deno test: booking proposals read from the brain (0052, scripts/brain-bookings.mjs).
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { dealsRows, findDate, findTime, handoffRow, messageRows, pastDeal } from '../../scripts/brain-bookings.mjs';

const today = '2026-12-11';

Deno.test('dates: explicit only, next one from today', () => {
  assertEquals(findDate('Sat 12/12 7 PM', today), '2026-12-12');
  assertEquals(findDate('Jan 4', today), '2027-01-04');
  assertEquals(findDate('12/1', today), '2026-12-01'); // recent past stays this year (dropped later)
  assertEquals(findDate('9/1', today), '2027-09-01'); // more than 60 days ago: next year
  assertEquals(findDate('2027-02-03', today), '2027-02-03');
  assertEquals(findDate('2/30', today), null);
  assertEquals(findDate('next Friday', today), null);
  assertEquals(findTime('Sun 12/13 6–10 PM'), '6 PM');
  assertEquals(findTime('4:15 pm'), '4:15 PM');
});

Deno.test('Deals.md: yes-stage rows with a date', () => {
  const md = `| Client | Owner chat | Stage | Value | Date | Crew |
|---|---|---|---|---|---|
| Fixture Diana (birthday, Dallas) | Zuhayr | Booked | $200 | Sat 12/12 7 PM | ? |
| Fixture Greg | Closer | Quoted (no reply) | $600 | Sun 12/13 6 PM | — |
| Fixture Mo | Closer | Yes | $300 | — | — |`;
  const rows = dealsRows(md, today);
  assertEquals(rows.length, 1);
  assertEquals([rows[0].client, rows[0].date, rows[0].time, rows[0].source], ['Fixture Diana', '2026-12-12', '7 PM', 'Deal Desk']);
});

Deno.test('handoffs: open deal updates with a yes and a date', () => {
  const note = (stage: string, status = 'open') => `---\nto: Deal Desk\nfrom: Closer\nstatus: ${status}\ntype: deal-update\n---\n# Deal update\n\n- **Client:** Fixture Sam (wedding)\n- **Stage:** ${stage}\n- **Date / time / place asked for:** Jan 9, 5 PM, Frisco\n`;
  assertEquals(handoffRow('a.md', note('Yes, asked to book'), today)?.date, '2027-01-09');
  assertEquals(handoffRow('a.md', note('Yes, asked to book'), today)?.client, 'Fixture Sam');
  assertEquals(handoffRow('a.md', note('Quoted'), today), null);
  assertEquals(handoffRow('a.md', note('Yes', 'done'), today), null);
  assertEquals(handoffRow('a.md', note('Quoted / Yes / asked to book / asked to pay / went quiet / Lost'), today), null);
});

Deno.test('F64: filmed, shot, delivered, closed-out, paid in full or past dates are skipped', () => {
  const md = `| Client | Owner chat | Stage | Value | Date | Crew |
|---|---|---|---|---|---|
| Fixture Ana | Zuhayr | Booked | $200 | Sat 12/12 7 PM | ? |
| Fixture Ben | Zuhayr | Booked, filmed | $200 | Sun 12/13 | ? |
| Fixture Cy | Zuhayr | Deposit (shot 12/9) | $200 | Mon 12/14 | ? |
| Fixture Di | Zuhayr | Booked · delivered | $200 | Tue 12/15 | ? |
| Fixture Ed | Zuhayr | Booked, closed-out | $200 | Wed 12/16 | ? |
| Fixture Flo | Zuhayr | Booked, paid in full | $200 | Thu 12/17 | ? |
| Fixture Gus (filmed already) | Zuhayr | Booked | $200 | Fri 12/18 | ? |
| Fixture Hal | Zuhayr | Booked | $200 | Thu 12/10 | ? |
| Fixture Ivy (headshots) | Zuhayr | Booked | $200 | Sat 12/19 | ? |`;
  const rows = dealsRows(md, today);
  assertEquals(rows.map((r: { client: string }) => r.client), ['Fixture Ana', 'Fixture Ivy']);
  const note = (stage: string, when: string) => `---\nto: Deal Desk\nstatus: open\n---\n- **Client:** Fixture Sam\n- **Stage:** ${stage}\n- **Date / time / place asked for:** ${when}\n`;
  assertEquals(handoffRow('a.md', note('Booked, filmed', 'Jan 9, 5 PM'), today), null);
  assertEquals(handoffRow('a.md', note('Yes, paid in full', 'Jan 9'), today), null);
  assertEquals(handoffRow('a.md', note('Booked', 'Dec 10, 5 PM'), today), null); // yesterday
  assertEquals(handoffRow('a.md', note('Booked', 'Delivered Jan 9'), today), null);
  assertEquals(handoffRow('a.md', note('Booked', 'Dec 11, 5 PM'), today)?.date, today); // today stays
  assertEquals(pastDeal('Booked', 'Booked · 12/20', '2026-12-20', today), false);
  assertEquals(pastDeal('Closed out', '', '2026-12-20', today), true);
});

Deno.test('messages file: Messages rows only, capped', () => {
  const rows = messageRows({ rows: [
    { source: 'Messages', who: 'Fixture Person', said: 'x'.repeat(900), date: '2027-01-20', time: '5 PM' },
    { source: 'Messages', who: 'No date', said: 'hi' },
    { source: 'Lead', who: 'Wrong', date: '2027-01-20' },
  ] });
  assertEquals(rows.length, 1);
  assertEquals(rows[0].said.length, 300);
});

Deno.test('messages file: F57 scanner sources and kind_of', () => {
  const rows = messageRows([
    { source: 'Gmail', who: 'Mail Person', date: '2027-01-20', kind_of: 'Meeting' },
    { source: 'Thumbtack', who: 'Tack Person', date: '2027-01-21', kind_of: 'party' },
    { who: 'No source', date: '2027-01-22' },
    { source: 'Instagram', who: 'Gram', date: '2027-01-23', kind_of: 'edit' },
    { source: 'Slack', who: 'Slacker', date: '2027-01-24' },
    { source: 'WhatsApp', who: 'Whats', date: '2027-01-25', kind_of: 'retainer' },
    { source: 'Deal Desk', who: 'Not scanner', date: '2027-01-25' },
  ]);
  assertEquals(rows.map((r: { source: string }) => r.source), ['Gmail', 'Thumbtack', 'Messages', 'Instagram', 'Slack', 'WhatsApp']);
  assertEquals(rows[0].kind_of, 'meeting');
  assertEquals('kind_of' in rows[1], false);
  assertEquals(rows[5].kind_of, 'retainer');
});
