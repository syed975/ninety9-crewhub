// deno test supabase/functions — Notion Shoot page → CrewHub tickets.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { centralParts, crewhubSummary, matchCrew, planTickets, seriesKey, shootFacts, shouldPost, type ExistingTicket, type PersonLite, postable, publicTitle } from './mapping.ts';
import type { NotionPage } from './notion.ts';

const title = (t: string) => ({ type: 'title', title: [{ plain_text: t }] });
const text = (t: string) => ({ type: 'rich_text', rich_text: [{ plain_text: t }] });
const select = (n: string) => ({ type: 'select', select: { name: n } });
const status = (n: string) => ({ type: 'status', status: { name: n } });

function page(props: Record<string, unknown>, extra: Partial<NotionPage> = {}): NotionPage {
  return {
    id: 'page-1', archived: false, in_trash: false, last_edited_time: '2026-12-10T00:00:00.000Z',
    properties: {
      Shoot: title('Acme promo'),
      Date: { type: 'date', date: { start: '2026-12-12T18:00:00.000-06:00', end: '2026-12-12T21:00:00.000-06:00' } },
      Location: text('Dallas'),
      Type: select('Video'),
      Stage: status('Booked'),
      Hours: { type: 'number', number: 3 },
      Crew: { type: 'multi_select', multi_select: [] },
      Client: { type: 'relation', relation: [{ id: 'client-1' }] },
      ...props,
    },
    ...extra,
  } as unknown as NotionPage;
}

const people: PersonLite[] = [
  { id: 'p-julian', name: 'Julian Reyes', notion_user: null, active: true },
  { id: 'p-maya', name: 'Maya Chen', notion_user: 'maya@x.test', active: true },
  { id: 'p-old', name: 'Old Crew', notion_user: null, active: false },
];

Deno.test('centralParts converts to Central day and "6 PM"', () => {
  assertEquals(centralParts('2026-12-13T00:30:00.000Z'), { day: '2026-12-12', time: '6:30 PM' });
  assertEquals(centralParts(null), { day: null, time: null });
});

Deno.test('shootFacts reads the Shoot page', () => {
  const f = shootFacts(page({}));
  assertEquals([f.title, f.day, f.startTime, f.endTime, f.place, f.kind, f.hours], ['Acme promo', '2026-12-12', '6 PM', '9 PM', 'Dallas', 'Video', 3]);
  assertEquals(f.clientNotionIds, ['client-1']);
  assert(f.editing, 'video shoots get an edit part');
  assert(!f.cancelled && !f.done);
  assertEquals(shootFacts(page({ Type: select('Photo') })).editing, false);
  assertEquals(shootFacts(page({ Editing: { type: 'checkbox', checkbox: true }, Type: select('Photo') })).editing, true);
  assert(shootFacts(page({ Stage: status('Cancelled') })).cancelled);
  assert(shootFacts(page({}, { archived: true })).cancelled);
  assert(shootFacts(page({ Stage: status('Delivered') })).done);
});

Deno.test('no crew: one open shoot part + one open edit part', () => {
  const plan = planTickets(shootFacts(page({})), [], people);
  assertEquals(plan.create.map((t) => [t.part, t.status, t.person_id]), [['shoot', 'open', null], ['edit', 'open', null]]);
  assertEquals(plan.create[1].title, 'Acme promo – edit');
  assertEquals(plan.assignedPeople, []);
});

Deno.test('crew in Notion: shoot parts assigned to them (alias + first name), edit stays open', () => {
  const crew = { type: 'multi_select', multi_select: [{ name: 'juvsionz' }, { name: 'Maya' }, { name: 'Old' }, { name: 'Nobody' }] };
  const plan = planTickets(shootFacts(page({ Crew: crew })), [], people);
  assertEquals(plan.create.filter((t) => t.part === 'shoot').map((t) => [t.status, t.person_id]), [['grabbed', 'p-julian'], ['grabbed', 'p-maya']]);
  assertEquals(plan.create.find((t) => t.part === 'edit')?.status, 'open');
  assertEquals(plan.assignedPeople, ['p-julian', 'p-maya']);
});

const existing = (o: Partial<ExistingTicket>): ExistingTicket => ({
  id: 't-shoot', part: 'shoot', status: 'open', person_id: null, title: 'Acme promo', day: '2026-12-12',
  start_time: '6 PM', end_time: '9 PM', place: 'Dallas', kind: 'Video', est_hours: 3, ...o,
});

Deno.test('runs twice without duplicates (dedup)', () => {
  const f = shootFacts(page({}));
  const plan = planTickets(f, [existing({}), existing({ id: 't-edit', part: 'edit', title: 'Acme promo – edit' })], people);
  assertEquals(plan, { create: [], update: [], cancel: [], assignedPeople: [] });
});

Deno.test('Notion wins for facts; the app keeps grabs', () => {
  const f = shootFacts(page({ Location: text('Fort Worth') }));
  const plan = planTickets(f, [existing({ status: 'grabbed', person_id: 'p-maya' })], people);
  assertEquals(plan.update, [{ id: 't-shoot', fields: { place: 'Fort Worth' } }]);
  assertEquals(plan.cancel, []);
});

Deno.test('crew added in Notion reuses the open shoot part', () => {
  const crew = { type: 'multi_select', multi_select: [{ name: 'Julian' }] };
  const plan = planTickets(shootFacts(page({ Crew: crew })), [existing({}), existing({ id: 't-edit', part: 'edit', title: 'Acme promo – edit' })], people);
  assertEquals(plan.create, []);
  assertEquals(plan.update[0].id, 't-shoot');
  assertEquals(plan.update[0].fields.person_id, 'p-julian');
});

Deno.test('cancelled in Notion cancels every ticket not done', () => {
  const plan = planTickets(shootFacts(page({ Stage: status('Cancelled') })), [
    existing({}), existing({ id: 't-done', part: 'edit', status: 'done' }), existing({ id: 't-x', status: 'cancelled' }),
  ], people);
  assertEquals(plan.cancel, ['t-shoot']);
  assertEquals(plan.create, []);
});

Deno.test('matchCrew ignores inactive people', () => {
  assertEquals(matchCrew(['Old Crew'], people), []);
});

// Rows as 0018 seeds them from the brain's crew.json.
const crew: PersonLite[] = [
  { id: 'p-zuhayr', name: 'Zuhayr Anees', notion_user: null, active: true, notion_aliases: ['Syed', 'Zuhayr'] },
  { id: 'p-ebrahim', name: 'Ebrahim', notion_user: null, active: true, notion_aliases: ['Ebrahim', 'Ibrahim'] },
  { id: 'p-julian', name: 'Julian', notion_user: null, active: true, notion_aliases: ['Juvsionz', 'Julian'] },
  { id: 'p-old', name: 'Gone', notion_user: null, active: false, notion_aliases: ['Ghost'] },
];
const ids = (xs: PersonLite[]) => xs.map((p) => p.id);

Deno.test('matchCrew uses notion_aliases: Ibrahim, Syed, Juvsionz', () => {
  assertEquals(ids(matchCrew(['Ibrahim'], crew)), ['p-ebrahim']);
  assertEquals(ids(matchCrew(['Syed'], crew)), ['p-zuhayr']);
  assertEquals(ids(matchCrew(['Juvsionz'], crew)), ['p-julian']);
  assertEquals(ids(matchCrew(['  ibrahim ', 'SYED', 'juvsionz'], crew)), ['p-ebrahim', 'p-zuhayr', 'p-julian']);
});

Deno.test('matchCrew: no duplicates, inactive aliases ignored, unknown tags skipped', () => {
  assertEquals(ids(matchCrew(['Ibrahim', 'Ebrahim'], crew)), ['p-ebrahim']);
  assertEquals(matchCrew(['Ghost', 'Nobody', ''], crew), []);
});

Deno.test('matchCrew falls back to CREW_ALIASES when a row has no aliases', () => {
  const bare = crew.map((p) => ({ ...p, notion_aliases: [] }));
  assertEquals(ids(matchCrew(['Juvsionz', 'Syed'], bare)), ['p-julian', 'p-zuhayr']);
  assertEquals(matchCrew(['Ibrahim'], bare), []); // not in the fallback list
});

Deno.test('crewhubSummary: who has what and hours, never dollars', () => {
  const s = crewhubSummary([{ part: 'shoot', status: 'grabbed', person: 'Julian' }, { part: 'edit', status: 'open', person: null }], 4.5);
  assertEquals(s, 'CrewHub · Shoot: Julian (taken) · Edit: open · 4.5h logged');
  assert(!s.includes('$'));
});

Deno.test('Tentative (quoted) shoot: no crew tickets, even with crew named in Notion', () => {
  const crew = { type: 'multi_select', multi_select: [{ name: 'Julian' }] };
  const f = shootFacts(page({ Stage: status('Tentative'), Crew: crew }));
  assert(f.tentative && !f.cancelled && !f.done);
  const plan = planTickets(f, [], people);
  assertEquals(plan, { create: [], update: [], cancel: [], assignedPeople: [] });
});

Deno.test('Scheduled → Tentative cancels open tickets but keeps ones someone holds', () => {
  const plan = planTickets(shootFacts(page({ Stage: status('Tentative') })), [
    existing({}), existing({ id: 't-held', status: 'grabbed', person_id: 'p-maya' }),
  ], people);
  assertEquals(plan.cancel, ['t-shoot']);
  assertEquals(plan.create, []);
  assertEquals(plan.assignedPeople, []);
});

Deno.test('Scheduled is not tentative', () => {
  assertEquals(shootFacts(page({ Stage: status('Scheduled') })).tentative, false);
});

Deno.test('publicTitle hides marketplace client names', () => {
  assertEquals(publicTitle('Swapnil – event photos (Thumbtack SC)', false), 'Event photos');
  assertEquals(publicTitle('Shaine – video production (Thumbtack SH)', false), 'Video production');
  assertEquals(publicTitle('MAS Dallas', false), 'MAS Dallas');
  assertEquals(publicTitle('Smith', true, 'Photo'), 'Photo job');
});

Deno.test('postable skips past and undated shoots', () => {
  const today = '2026-12-10';
  assertEquals(postable([{ part: 'shoot', day: '2026-11-01', due: null }], today), false);
  assertEquals(postable([{ part: 'shoot', day: null, due: null }], today), false);
  assertEquals(postable([{ part: 'shoot', day: '2026-12-10', due: null }, { part: 'edit', day: null, due: null }], today), true);
  assertEquals(postable([{ part: 'edit', day: null, due: null }], today), true);
  assertEquals(postable([{ part: 'edit', day: null, due: '2026-12-01' }], today), false);
});

Deno.test('crew named in Notion but not a CrewHub person: crewed, no open shoot part', () => {
  const f = shootFacts(page({ Crew: { type: 'multi_select', multi_select: [{ name: 'Ebrahim' }] } }));
  const plan = planTickets(f, [], people);
  assert(!plan.create.some((t) => t.part === 'shoot'));
  const openShoot = { id: 't-1', part: 'shoot', status: 'open', person_id: null, title: 'Acme promo', day: '2026-12-12', start_time: '6 PM', end_time: '9 PM', place: 'Dallas', kind: 'Video', est_hours: 3 } as ExistingTicket;
  assertEquals(planTickets(f, [openShoot], people).cancel, ['t-1']);
});

Deno.test('shouldPost: booked, today or later, no Notion crew', () => {
  const parts = [{ part: 'shoot', day: '2026-12-12', due: null }];
  assert(shouldPost({ status: 'scheduled', notion_crew: [] }, parts, '2026-12-10'));
  assert(!shouldPost({ status: 'tentative', notion_crew: [] }, parts, '2026-12-10'));
  assert(!shouldPost({ status: 'scheduled', notion_crew: ['Ebrahim'] }, parts, '2026-12-10'));
  assert(!shouldPost({ status: 'scheduled', notion_crew: null }, parts, '2026-12-10'));
  assert(!shouldPost({ status: 'scheduled', notion_crew: [] }, parts, '2026-12-13'));
  assert(shouldPost(null, [{ part: 'edit', day: null, due: null }], '2026-12-10'));
  assert(!shouldPost(null, [], '2026-12-10'));
});

Deno.test('seriesKey: same series, same week → same key', () => {
  assertEquals(seriesKey('Elevation session 12/8', '2026-12-08'), seriesKey('Elevation session 12/10', '2026-12-10'));
  assert(seriesKey('Elevation session', '2026-12-08') !== seriesKey('Elevation session', '2026-12-15'));
  assertEquals(seriesKey('Elevation session – edit', '2026-12-08'), seriesKey('Elevation session', '2026-12-08'));
  assertEquals(seriesKey('x', null), null);
});
