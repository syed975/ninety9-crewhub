// deno test supabase/functions — Tickets screen edits → Notion Shoots properties (F62).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { crewTags, findFilter, keyFromLine, pageOnce, shootWriteProps, slateKey, to24, type PartNow, type ShootNow } from './shoot_writes_map.ts';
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

// Finding 5: a retry after a lost notion_id save must not make a second Notion page.
const SID = '00000000-0000-0000-0000-0000007400a1';
const withHub: Schema = { ...schema, CrewHub: { type: 'rich_text' } };

Deno.test('slate key: written and read back from the CrewHub line', () => {
  assertEquals(keyFromLine(`CrewHub · new from Slate · ${slateKey(SID)}`), SID);
  assertEquals([keyFromLine('CrewHub · Shoot: open'), keyFromLine(null), keyFromLine('slate:not-a-uuid')], [null, null, null]);
});

Deno.test('pageOnce: first run creates one page with the key; a retry finds it and creates nothing', async () => {
  const pages: { id: string; props: Record<string, unknown> }[] = [];
  const line = (p: Record<string, unknown>) => ((p.CrewHub as any)?.rich_text?.[0]?.text?.content ?? '') as string;
  const find = (f: any) => Promise.resolve(pages.filter((p) => line(p.props).includes(f.rich_text.contains)));
  const create = (props: Record<string, unknown>) => { const pg = { id: `page-${pages.length + 1}`, props }; pages.push(pg); return Promise.resolve(pg); };
  const { props } = shootWriteProps(shoot(), [], people, withHub);
  const a = await pageOnce(SID, shoot(), props, withHub, find, create);
  // The notion_id save failed here; the write retries.
  const b = await pageOnce(SID, shoot(), props, withHub, find, create);
  assertEquals([a, b, pages.length], [{ id: 'page-1', found: false }, { id: 'page-1', found: true }, 1]);
  assertEquals(keyFromLine(line(pages[0].props)), SID);
  // Another shoot still gets its own page.
  const c = await pageOnce('00000000-0000-0000-0000-0000007400a2', shoot(), props, withHub, find, create);
  assertEquals([c.found, pages.length], [false, 2]);
});

Deno.test('findFilter: by key, else by title + day, else no lookup', () => {
  assertEquals(findFilter(SID, shoot(), withHub), { property: 'CrewHub', rich_text: { contains: slateKey(SID) } });
  assertEquals(findFilter(SID, shoot(), schema), { and: [{ property: 'Shoot', title: { equals: 'Elevation – Thursday service' } }, { property: 'Date', date: { equals: '2026-12-17' } }] });
  assertEquals(findFilter(SID, shoot({ day: null }), schema), null);
});

Deno.test('pageOnce without a CrewHub property: no key written, title + day lookup still stops a twin', async () => {
  const made: Record<string, unknown>[] = [];
  let found: { id: string }[] = [];
  const create = (p: Record<string, unknown>) => { made.push(p); found = [{ id: 'page-x' }]; return Promise.resolve({ id: 'page-x' }); };
  const { props } = shootWriteProps(shoot(), [], people, schema);
  await pageOnce(SID, shoot(), props, schema, () => Promise.resolve(found), create);
  const again = await pageOnce(SID, shoot(), props, schema, () => Promise.resolve(found), create);
  assertEquals([made.length, 'CrewHub' in made[0], again.found], [1, false, true]);
});
