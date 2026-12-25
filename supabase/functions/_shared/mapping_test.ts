// deno test supabase/functions — Notion Shoot page → CrewHub tickets.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { centralParts, clientFromTitle, crewhubSummary, matchCrew, planTickets, seriesKey, shootFacts, shouldPost, type ExistingTicket, type PersonLite, postable, publicTitle } from './mapping.ts';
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
  assertEquals(f.leadNotionId, null); // no Lead relation
  assertEquals(shootFacts(page({ Lead: { type: 'relation', relation: [{ id: 'lead-9' }, { id: 'lead-10' }] } })).leadNotionId, 'lead-9');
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

// 0071 (12/13): Julian off the crew, Siraj on it. A Juvsionz tag left on an old Notion shoot matches nobody.
Deno.test('matchCrew: Siraj tag maps; an inactive Julian never does', () => {
  const now = [...crew.map((p) => (p.id === 'p-julian' ? { ...p, active: false } : p)),
    { id: 'p-siraj', name: 'Siraj', notion_user: null, active: true, notion_aliases: ['Siraj'] }];
  assertEquals(ids(matchCrew(['Siraj'], now)), ['p-siraj']);
  assertEquals(ids(matchCrew(['siraj', 'Juvsionz', 'Julian'], now)), ['p-siraj']);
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

Deno.test('Scheduled → Tentative with crew named cancels open tickets but keeps ones someone holds', () => {
  const crew = { type: 'multi_select', multi_select: [{ name: 'Julian' }] };
  const plan = planTickets(shootFacts(page({ Stage: status('Tentative'), Crew: crew })), [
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

// ---------------------------------------------------------------- F18 (12/11): Essentials

Deno.test('Tentative (quoted) shoot with no crew: no tickets (ticket restart 12/24)', () => {
  const f = shootFacts(page({ Stage: status('Tentative') }));
  assertEquals(planTickets(f, [], people).create, []);
});

Deno.test('Tentative cancels open tickets left from before, keeps held ones', () => {
  const f = shootFacts(page({ Stage: status('Tentative') }));
  const plan = planTickets(f, [existing({}), existing({ id: 't-edit', part: 'edit', title: 'Acme promo – edit', kind: 'Video editing', est_hours: 0, status: 'grabbed', person_id: 'p-maya' })], people);
  assertEquals([plan.create, plan.cancel], [[], ['t-shoot']]);
});

Deno.test('photo-only shoot: shoot part, no edit part; Headshots and Live stream too', () => {
  for (const t of ['Photo', 'Headshots', 'Live stream']) {
    const plan = planTickets(shootFacts(page({ Type: select(t) })), [], people);
    assertEquals(plan.create.map((x) => x.part), ['shoot'], t);
  }
  assertEquals(planTickets(shootFacts(page({ Type: select('Photo + Video') })), [], people).create.map((x) => x.part), ['shoot', 'edit']);
});

Deno.test('Edit only: one open edit part, no shoot part', () => {
  const plan = planTickets(shootFacts(page({ Type: select('Edit only') })), [], people);
  assertEquals(plan.create.map((x) => [x.part, x.status]), [['edit', 'open']]);
});

Deno.test('Editor named in Notion who is not a Slate person: the edit part is crewed', () => {
  const f = shootFacts(page({ Editor: text('Huzaifa') }));
  assertEquals(f.editorNames, ['Huzaifa']);
  assertEquals(planTickets(f, [], people).create.map((x) => x.part), ['shoot']);
  const plan = planTickets(f, [existing({}), existing({ id: 't-edit', part: 'edit', title: 'Acme promo – edit', kind: 'Video editing', est_hours: 0 })], people);
  assertEquals(plan.cancel, ['t-edit']);
});

Deno.test('Editor named in Notion who is a Slate person: the edit part is theirs (12/24)', () => {
  const f = shootFacts(page({ Editor: text('Maya') }));
  const plan = planTickets(f, [], people);
  assertEquals(plan.create.map((x) => [x.part, x.status, x.person_id]), [['shoot', 'open', null], ['edit', 'grabbed', 'p-maya']]);
  // An open edit part from before is given to them, not doubled.
  const again = planTickets(f, [existing({}), existing({ id: 't-edit', part: 'edit', title: 'Acme promo – edit', kind: 'Video editing', est_hours: 0 })], people);
  assertEquals(again.create, []);
  assertEquals(again.update.find((u) => u.id === 't-edit')?.fields.person_id, 'p-maya');
  assertEquals(again.cancel, []);
});

Deno.test('Notion Crew names count as crewed even with no CrewHub person (Elevation)', () => {
  const crew = { type: 'multi_select', multi_select: [{ name: 'Ebrahim' }, { name: 'Abdullah' }] };
  const f = shootFacts(page({ Shoot: title('Elevation event (Thu)'), Stage: status('Scheduled'), Type: { type: 'select', select: null }, Crew: crew }));
  const plan = planTickets(f, [], people);
  assertEquals(plan.create, []);
  assert(!shouldPost({ status: 'scheduled', notion_crew: f.crewNames }, [{ part: 'shoot', day: '2026-12-20', due: null }], '2026-12-11'));
});

Deno.test('clientFromTitle: client from the page title when the relation is empty', () => {
  const name = (t: string) => clientFromTitle(t)?.name ?? null;
  assertEquals(name('Shaine – video production (Thumbtack SH)'), 'Shaine');
  assertEquals(name('Ryan K. – NYE wedding ceremony photos, 2 hrs (Thumbtack RK)'), 'Ryan K.');
  assertEquals(name('Elevation event (Thu)'), 'Elevation');
  assertEquals(name('Elevation event (Sun)'), 'Elevation');
  assertEquals(name('Justin L. proposal photos (Thumbtack)'), 'Justin L.');
  assertEquals(name('JG proposal shoot (Thumbtack quote)'), 'JG');
  assertEquals(name('MA wedding video (Thumbtack quote)'), 'MA');
  assertEquals(name('Acme promo'), 'Acme');
  assertEquals(name('Untitled shoot'), null);
  assertEquals(name('Event'), 'Event');
  // Same client, same key, on every run and every day of a series.
  assertEquals(clientFromTitle('Elevation event (Thu)')?.key, clientFromTitle('ELEVATION event (Tue)')?.key);
  assert(clientFromTitle('Elevation event (Thu)')!.key.startsWith('title:'));
});

Deno.test('a past or undated shoot gets no new tickets, even with crew named (12/24)', () => {
  assertEquals(planTickets(shootFacts(page({})), [], people, '2026-12-13').create, []);
  assertEquals(planTickets(shootFacts(page({})), [], people, '2026-12-12').create.length, 2);
  const crewed = shootFacts(page({ Crew: { type: 'multi_select', multi_select: [{ name: 'Maya' }] } }));
  assertEquals(planTickets(crewed, [], people, '2026-12-13').create, []);
  assertEquals(planTickets(shootFacts(page({ Date: { type: 'date', date: null } })), [], people, '2026-12-01').create, []);
});

// F20: Elevation shoots have Crew = Ebrahim + Abdullah. Both must get a shoot part.
const elevationCrew: PersonLite[] = [
  ...crew,
  { id: 'p-abdullah', name: 'Abdullah', notion_user: null, active: true, notion_aliases: ['Abdullah'] },
];
const elevation = () => shootFacts(page({
  Shoot: title('Elevation event (Sun)'), Stage: status('Scheduled'), Type: { type: 'select', select: null },
  Crew: { type: 'multi_select', multi_select: [{ name: 'Ebrahim' }, { name: 'Abdullah' }] },
}));

Deno.test('two crew on one shoot: both matched, both get a shoot part', () => {
  const f = elevation();
  assertEquals(ids(matchCrew(f.crewNames, elevationCrew)), ['p-ebrahim', 'p-abdullah']);
  const plan = planTickets(f, [], elevationCrew);
  assertEquals(plan.create.map((d) => [d.part, d.status, d.person_id]), [['shoot', 'grabbed', 'p-ebrahim'], ['shoot', 'grabbed', 'p-abdullah']]);
  assertEquals(plan.assignedPeople, ['p-ebrahim', 'p-abdullah']);
});

Deno.test('two crew, prod state before 0038: Abdullah holds one part, one part open → Ebrahim gets the open part', () => {
  const f = elevation();
  const held = existing({ id: 't-abd', title: f.title, status: 'grabbed', person_id: 'p-abdullah' });
  const open = existing({ id: 't-open', title: f.title });
  const plan = planTickets(f, [held, open], elevationCrew);
  assertEquals(plan.create, []);
  assertEquals(plan.cancel, []);
  const u = plan.update.find((x) => x.id === 't-open');
  assert(u, 'the open part is updated');
  assertEquals([u!.fields.status, u!.fields.person_id], ['grabbed', 'p-ebrahim']);
  assertEquals(plan.assignedPeople, ['p-ebrahim']);
});

// ---------------------------------------------------------------- spots (F62, 0074)

const ms = (names: string[]) => ({ type: 'multi_select', multi_select: names.map((name) => ({ name })) });
const shootT = (id: string, person: string | null, status = person ? 'grabbed' : 'open'): ExistingTicket =>
  ({ id, part: 'shoot', status, person_id: person, title: 'Acme promo', day: '2026-12-12', start_time: '6 PM', end_time: '9 PM', place: 'Dallas', kind: 'Video', est_hours: 3 });

Deno.test('spots 1: two crew named in Notion, only the first gets the spot (Elevation)', () => {
  const plan = planTickets(shootFacts(page({ Crew: ms(['Julian', 'Maya']) })), [], people, undefined, 1);
  const shoots = plan.create.filter((t) => t.part === 'shoot');
  assertEquals(shoots.map((t) => [t.status, t.person_id]), [['grabbed', 'p-julian']]);
  assertEquals(plan.assignedPeople, ['p-julian']);
});

Deno.test('spots 1, no crew: one open spot, and a re-sync makes none twice', () => {
  const f = shootFacts(page({}));
  const plan = planTickets(f, [], people, undefined, 1);
  assertEquals(plan.create.filter((t) => t.part === 'shoot').map((t) => t.status), ['open']);
  const again = planTickets(f, [shootT('s1', null)], people, undefined, 1);
  assertEquals(again.create.filter((t) => t.part === 'shoot'), []);
  assertEquals(again.cancel, []);
});

Deno.test('spots 3 with one crew in Notion: theirs + two open', () => {
  const plan = planTickets(shootFacts(page({ Crew: ms(['Maya']) })), [], people, undefined, 3);
  assertEquals(plan.create.filter((t) => t.part === 'shoot').map((t) => [t.status, t.person_id]),
    [['grabbed', 'p-maya'], ['open', null], ['open', null]]);
});

Deno.test('spots down to 1: extra open spots cancelled, a held spot is never taken', () => {
  const plan = planTickets(shootFacts(page({})), [shootT('s1', 'p-maya'), shootT('s2', null), shootT('s3', null)], people, undefined, 1);
  assertEquals(plan.cancel.sort(), ['s2', 's3']);
  assert(!plan.update.some((u) => u.fields.status === 'cancelled'));
});

Deno.test('spots: a Notion name that is not a CrewHub person still takes a spot', () => {
  const plan = planTickets(shootFacts(page({ Crew: ms(['Ebrahim']) })), [], people, undefined, 2);
  assertEquals(plan.create.filter((t) => t.part === 'shoot').map((t) => t.status), ['open']);
});

Deno.test('spots null keeps the old rule (one spot per Notion crew name)', () => {
  const plan = planTickets(shootFacts(page({ Crew: ms(['Julian', 'Maya']) })), [], people, undefined, null);
  assertEquals(plan.create.filter((t) => t.part === 'shoot').length, 2);
});
