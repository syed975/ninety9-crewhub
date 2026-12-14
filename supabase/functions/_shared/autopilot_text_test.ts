// Autopilot (0046): timing windows, brief/digest text, Got it → Notion, recurring Shoot pages.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { briefLines, briefNote, central, digestText, inWindow, paidProps, paidUpdate, recurringProps, WINDOWS, type Brief } from './autopilot_text.ts';

const brief: Brief = {
  day: '2026-12-12', today: [{ title: 'Elevation weekly', time: '6 PM', crew: 'Julian' }, { title: 'Diana birthday', time: '7 PM', crew: null }],
  no_crew_week: 1, unconfirmed: 1, unconfirmed_names: 'Julian', open_tickets: 2, deposits_due: 2, deposits_due_value: 475,
  money_late: 0, edits_due: 0, follow_ups: 3, reminders: 4, sync_problems: [],
};

Deno.test('central(): Central day and minutes, across DST', () => {
  assertEquals(central(new Date('2026-12-12T13:30:00Z')), { day: '2026-12-12', min: 7 * 60 + 30 });
  assertEquals(central(new Date('2026-07-01T04:59:00Z')), { day: '2026-06-30', min: 23 * 60 + 59 });
  assert(inWindow(7 * 60 + 30, WINDOWS.brief));
  assert(!inWindow(7 * 60 + 29, WINDOWS.brief));
  assert(!inWindow(12 * 60, WINDOWS.brief));
});

Deno.test('brief: money only in the app version, zero lines left out', () => {
  const app = briefLines(brief, true).join('\n');
  const slack = briefLines(brief, false).join('\n');
  assert(app.includes('Deposits due: 2 ($475)'));
  assert(!slack.includes('$'));
  assert(app.includes('- 7 PM · Diana birthday · needs crew'));
  assert(!app.includes('Payments late'));
  assert(!app.includes('Edits due'));
  const n = briefNote(brief);
  assertEquals(n.title, 'Today: 2 shoots');
  assert(!n.body.startsWith('Today'));
  assertEquals(briefNote({ ...brief, today: [], no_crew_week: 0, unconfirmed: 0, open_tickets: 0, deposits_due: 0, follow_ups: 0, reminders: 0 }),
    { title: 'Today: no shoots', body: 'Nothing needs you.' });
});

Deno.test('brief: stuck in pipeline (0057), names only in the app version', () => {
  const b = { ...brief, stuck: 4, stuck_top: [{ reason: 'Raw not uploaded', client: 'Acme' }, { reason: 'Edit due tomorrow', client: 'Beta' },
    { reason: 'No reply 3 days', client: 'Gamma' }] };
  assert(briefLines(b, true).includes('Stuck in pipeline: 4 (Raw not uploaded: Acme; Edit due tomorrow: Beta; No reply 3 days: Gamma)'));
  const slack = briefLines(b, false).join('\n');
  assert(slack.includes('Stuck in pipeline: 4 (Raw not uploaded, Edit due tomorrow, No reply 3 days)'));
  assert(!slack.includes('Acme'));
  assert(!briefLines({ ...b, stuck: 0 }, true).some((l) => l.startsWith('Stuck')));
  assert(!briefLines(brief, true).some((l) => l.startsWith('Stuck')));
});

Deno.test('digest: counts only', () => {
  const t = digestText({ day: '2026-12-12', shoots_today: 2, shoots_tomorrow: 1, tomorrow_no_crew: 1, open_tickets: 3, edits_due: 1,
    booked_today: 1, lost_today: 0, money_open: 4, reminders: 2, sync_problems: ['notion_leads'] });
  assert(!t.includes('$'));
  assert(t.includes('tomorrow: 1 (1 need crew)'));
  assert(t.includes('Sync problems: notion_leads'));
});

Deno.test('Got it → Notion: deposit, balance, monthly', () => {
  assertEquals(paidUpdate({ lead_id: 'a', pay_status: 'Deposit due', amount: 125, deal_stage: 'Approved', collected: null }),
    { status: 'Deposit paid', stage: 'Deposit', collected: 125 });
  assertEquals(paidUpdate({ lead_id: 'a', pay_status: 'Deposit overdue', amount: 125, deal_stage: 'Booked', collected: 0 }),
    { status: 'Deposit paid', stage: null, collected: 125 });
  assertEquals(paidUpdate({ lead_id: 'a', pay_status: 'Balance due', amount: 125, deal_stage: 'Delivered', collected: 125 }),
    { status: 'Paid in full', stage: null, collected: 250 });
  assertEquals(paidUpdate({ lead_id: 'a', pay_status: 'Monthly due', amount: 600, deal_stage: 'Booked', collected: 600 }).status, 'Monthly paid');
  const schema = { 'Pay status': { type: 'select' }, 'Deal stage': { type: 'select' }, Collected: { type: 'number' }, 'Paid on': { type: 'date' } };
  assertEquals(paidProps({ lead_id: 'a', pay_status: 'Deposit due', amount: 125, deal_stage: 'Yes', collected: null }, schema, '2026-12-12'), {
    'Pay status': { select: { name: 'Deposit paid' } }, 'Deal stage': { select: { name: 'Deposit' } },
    Collected: { number: 125 }, 'Paid on': { date: { start: '2026-12-12' } },
  });
  // A property missing from Notion is left out, not guessed.
  assertEquals(Object.keys(paidProps({ lead_id: 'a', pay_status: 'Balance due', amount: 1, deal_stage: 'Booked', collected: 1 }, { 'Pay status': { type: 'select' } }, '2026-12-12')), ['Pay status']);
});

Deno.test('recurring: one Notion Shoot per date, crew empty = no Crew', () => {
  const schema = { Shoot: { type: 'title' }, Date: { type: 'date' }, Stage: { type: 'status' }, Hours: { type: 'number' },
    Location: { type: 'rich_text' }, Type: { type: 'select' }, Crew: { type: 'multi_select' }, Notes: { type: 'rich_text' } };
  const p = recurringProps({ rule_id: 'r', day: '2026-12-16', title: 'Elevation weekly', start_time: '18:00', hours: 2, kind: 'Video',
    place: 'Plano', crew: [], existing: false }, schema);
  assertEquals(p.Date, { date: { start: '2026-12-16T18:00:00-06:00', end: '2026-12-16T20:00:00-06:00' } });
  assertEquals(p.Stage, { status: { name: 'Scheduled' } });
  assertEquals(p.Crew, undefined);
  assertEquals((p.Shoot as { title: { text: { content: string } }[] }).title[0].text.content, 'Elevation weekly');
  const q = recurringProps({ rule_id: 'r', day: '2026-12-16', title: 'X', start_time: null, hours: 2, kind: null, place: null, crew: ['Julian'], existing: false }, schema);
  assertEquals(q.Date, { date: { start: '2026-12-16' } });
  assertEquals(q.Crew, { multi_select: [{ name: 'Julian' }] });
});
