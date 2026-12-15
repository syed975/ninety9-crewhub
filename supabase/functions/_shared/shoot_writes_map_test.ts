// deno test supabase/functions — Tickets screen edits → Notion Shoots properties (F62).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { crewTags, shootWriteProps, to24, type PartNow, type ShootNow } from './shoot_writes_map.ts';
import { matchCrew, planTickets, shootFacts, type PersonLite } from './mapping.ts';
import type { NotionPage } from './notion.ts';
import type { Schema } from './sales_desk.ts';

const schema: Schema = {
  Shoot: { type: 'title' }, Date: { type: 'date' }, Location: { type: 'rich_text' }, Hours: { type: 'number' },
  Type: { type: 'select' }, Stage: { type: 'status' }, Editor: { type: 'rich_text' }, Notes: { type: 'rich_text' }, Price: { type: 'number' },
  Crew: { type: 'multi_select', multi_select: { options: [{ name: 'Syed' }, { name: 'Siraj' }, { name: 'Juvsionz' }, { name: 'Ebrahim' }] } },
};
const people: PersonLite[] = [
  { id: 'p-z', name: 'Zuhayr Anees', notion_user: null, active: true, notion_aliases: ['Syed'] },
  { id: 'p-s', name: 'Siraj K', notion_user: null, active: true },
  { id: 'p-j', name: 'Julian Reyes', notion_user: null, active: false, notion_aliases: ['Juvsionz'] },
  { id: 'p-a', name: 'Afan M', notion_user: null, active: true },
];
const shoot = (x: Partial<ShootNow> = {}): ShootNow => ({ title: 'Elevation – Thursday service', kind: 'Video', day: '2026-12-17', start_time: '7 PM',
  end_time: null, place: 'Allen', est_hours: 3, status: 'scheduled', notion_crew: [], ...x });

Deno.test('to24 reads Slate and typed times', () => {
  assertEquals([to24('7 PM'), to24('9:30 am'), to24('12 AM'), to24('14:05'), to24('soon'), to24(null), to24('25:00')], ['19:00', '09:30', '00:00', '14:05', null, null, null]);
});

Deno.test('edit → Date, Location, Hours, Type, Stage; never Notes or Price', () => {
  const { props } = shootWriteProps(shoot(), [], people, schema);
  assertEquals(props.Date, { date: { start: '2026-12-17T19:00:00-06:00', end: '2026-12-17T22:00:00-06:00' } });
  assertEquals(props.Location, { rich_text: [{ type: 'text', text: { content: 'Allen' } }] });
  assertEquals(props.Hours, { number: 3 });
  assertEquals(props.Type, { select: { name: 'Video' } });
  assertEquals(props.Stage, { status: { name: 'Scheduled' } });
  assert(!('Notes' in props) && !('Price' in props));
  assertEquals(shootWriteProps(shoot({ start_time: null }), [], people, schema).props.Date, { date: { start: '2026-12-17' } });
  assertEquals(shootWriteProps(shoot({ end_time: '8:30 PM' }), [], people, schema).props.Date,
    { date: { start: '2026-12-17T19:00:00-06:00', end: '2026-12-17T20:30:00-06:00' } });
});

Deno.test('removed shoot → Stage Cancelled', () => {
  assertEquals(shootWriteProps(shoot({ status: 'cancelled' }), [], people, schema).props.Stage, { status: { name: 'Cancelled' } });
});

Deno.test('Crew: holders by their Notion tag (Zuhayr → Syed), outside names kept, unassigned gone', () => {
  const parts: PartNow[] = [{ part: 'shoot', status: 'grabbed', person_id: 'p-z' }, { part: 'shoot', status: 'open', person_id: null },
    { part: 'shoot', status: 'cancelled', person_id: 'p-a' }];
  assertEquals(crewTags(['Siraj', 'Ebrahim', 'Juvsionz'], parts, people, ['Syed', 'Siraj', 'Juvsionz', 'Ebrahim']), ['Ebrahim', 'Syed']);
  const { props, crew } = shootWriteProps(shoot({ notion_crew: ['Siraj'] }), parts, people, schema);
  assertEquals(crew, ['Syed']);
  assertEquals(props.Crew, { multi_select: [{ name: 'Syed' }] });
  // Someone with no Notion option yet goes by first name.
  assertEquals(crewTags([], [{ part: 'shoot', status: 'grabbed', person_id: 'p-a' }], people, ['Syed']), ['Afan']);
});

Deno.test('Tentative: Crew left alone (the pencilled names are not tickets)', () => {
  const r = shootWriteProps(shoot({ status: 'tentative', notion_crew: ['Siraj'] }), [], people, schema);
  assert(!('Crew' in r.props));
  assertEquals(r.crew, null);
});

Deno.test('Editor: holder of the edit part, cleared when open, untouched with no edit part', () => {
  assertEquals(shootWriteProps(shoot(), [{ part: 'edit', status: 'grabbed', person_id: 'p-a' }], people, schema).props.Editor,
    { rich_text: [{ type: 'text', text: { content: 'Afan' } }] });
  assertEquals(shootWriteProps(shoot(), [{ part: 'edit', status: 'open', person_id: null }], people, schema).props.Editor, { rich_text: [] });
  assert(!('Editor' in shootWriteProps(shoot(), [], people, schema).props));
});

Deno.test('round trip: what we write, the next sync plans the same (assign survives, spots honored)', () => {
  const parts: PartNow[] = [{ part: 'shoot', status: 'grabbed', person_id: 'p-s' }];
  const { props } = shootWriteProps(shoot(), parts, people, schema);
  const page = { id: 'pg', last_edited_time: '2026-12-14T00:00:00Z', properties: { ...props, Shoot: { type: 'title', title: [{ plain_text: 'Elevation – Thursday service' }] },
    Location: { type: 'rich_text', rich_text: [{ plain_text: 'Allen' }] }, Crew: { type: 'multi_select', multi_select: [{ name: 'Siraj' }] },
    Date: { type: 'date', date: (props.Date as { date: unknown }).date }, Stage: { type: 'status', status: { name: 'Scheduled' } },
    Type: { type: 'select', select: { name: 'Video' } }, Hours: { type: 'number', number: 3 } } } as unknown as NotionPage;
  const f = shootFacts(page);
  assertEquals([f.day, f.startTime, f.endTime, f.place], ['2026-12-17', '7 PM', '10 PM', 'Allen']);
  assertEquals(matchCrew(f.crewNames, people).map((p) => p.id), ['p-s']);
  const existing = [{ id: 't1', part: 'shoot' as const, status: 'grabbed', person_id: 'p-s', title: f.title, day: f.day, start_time: f.startTime,
    end_time: f.endTime, place: f.place, kind: f.kind, est_hours: 3 }];
  const plan = planTickets(f, existing, people, '2026-12-14', 1);
  assertEquals(plan.cancel, []);
  assertEquals(plan.create.filter((t) => t.part === 'shoot'), []);
  assertEquals(plan.update.filter((u) => 'person_id' in u.fields || 'status' in u.fields), []);
});
