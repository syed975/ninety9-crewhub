// Sales desk (0039): Shoots properties, Lead notes append, Deal Desk text, dispatch timing.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { brainDispatchRequest, cancelProps, centralIso, clock12, dealDeskBody, type Final, leadProps, plusHours, sameShoot, type Schema, shootProps, shouldDispatch, typeOptions } from './sales_desk.ts';

const F: Final = {
  id: 'f1', lead_notion_id: 'lead-1', business: 'Justin Lawson', service: 'Photo', day: '2026-12-12', start_time: '16:15',
  hours: 2, place: 'Legacy West, Plano', crew: [], price: 250, deposit: 125, note: 'Meet at the fountain',
  shoot_notion_id: null, shoot_url: null, lead_updated: false, command_id: null,
};
const SHOOTS: Schema = {
  Shoot: { type: 'title' }, Date: { type: 'date' }, Crew: { type: 'multi_select' }, Stage: { type: 'status' },
  Location: { type: 'rich_text' }, Hours: { type: 'number' }, Notes: { type: 'rich_text' },
  Type: { type: 'select', select: { options: [{ name: 'Video' }, { name: 'Photo' }, { name: 'Photo + video' }] } },
};

Deno.test('Central time with the right offset (CST in December, CDT in July)', () => {
  assertEquals(centralIso('2026-12-12', '16:15'), '2026-12-12T16:15:00-06:00');
  assertEquals(centralIso('2026-07-04', '9:00'), '2026-07-04T09:00:00-05:00');
  assertEquals(plusHours('2026-12-12T16:15:00-06:00', 2.5), '2026-12-12T18:45:00-06:00');
  assertEquals(plusHours('2026-12-12T23:00:00-06:00', 2), '2026-12-13T01:00:00-06:00');
  assertEquals(clock12('16:15'), '4:15 PM');
  assertEquals(clock12('09:00'), '9 AM');
});

Deno.test('Shoot: Scheduled, no Crew (open tickets), and never the price', () => {
  const { props } = shootProps(F, SHOOTS, '2026-12-11');
  assertEquals(props.Shoot, { title: [{ type: 'text', text: { content: 'Justin Lawson · Photo' } }] });
  assertEquals(props.Date, { date: { start: '2026-12-12T16:15:00-06:00', end: '2026-12-12T18:15:00-06:00' } });
  assertEquals(props.Stage, { status: { name: 'Scheduled' } });
  assertEquals(props.Hours, { number: 2 });
  assertEquals(props.Type, { select: { name: 'Photo' } });
  assert(!('Crew' in props), 'crew empty means no Crew value');
  const all = JSON.stringify(props);
  assert(!/250|125|\$/.test(all), 'no price or deposit in Shoots: ' + all);
  assert(all.includes('Finalized in Slate 2026-12-11. Meet at the fountain'));
});

Deno.test('Shoot: picked crew by the Crew property type; people type is skipped', () => {
  assertEquals(shootProps({ ...F, crew: ['Julian', 'Ebrahim'] }, SHOOTS, 'x').props.Crew, { multi_select: [{ name: 'Julian' }, { name: 'Ebrahim' }] });
  const asText = shootProps({ ...F, crew: ['Julian'] }, { ...SHOOTS, Crew: { type: 'rich_text' } }, 'x').props.Crew;
  assertEquals(asText, { rich_text: [{ type: 'text', text: { content: 'Julian' } }] });
  const r = shootProps({ ...F, crew: ['Julian'] }, { ...SHOOTS, Crew: { type: 'people' } }, 'x');
  assert(!('Crew' in r.props) && r.skipped.includes('Crew'));
  // No start time: date only.
  assertEquals(shootProps({ ...F, start_time: null }, SHOOTS, 'x').props.Date, { date: { start: '2026-12-12' } });
  assertEquals(typeOptions(SHOOTS), ['Video', 'Photo', 'Photo + video']);
});

Deno.test('Lead: Notes appended (old pieces kept as they were), Status Won', () => {
  const schema: Schema = { Notes: { type: 'rich_text' }, Status: { type: 'select' } };
  const old = { type: 'rich_text', rich_text: [{ type: 'text', text: { content: 'DD: Yes 12/10' }, annotations: { bold: true }, plain_text: 'DD: Yes 12/10', href: null }] };
  const { props, notesSkipped } = leadProps(schema, old, 'Finalized in Slate 2026-12-11');
  assert(!notesSkipped);
  assertEquals(props.Notes, { rich_text: [
    { type: 'text', text: { content: 'DD: Yes 12/10' }, annotations: { bold: true } },
    { type: 'text', text: { content: '\nFinalized in Slate 2026-12-11' } },
  ] });
  assertEquals(props.Status, { select: { name: 'Won' } });
  // Empty notes: no leading newline. Status as a status property.
  const r = leadProps({ Notes: { type: 'rich_text' }, Status: { type: 'status' } }, undefined, 'x');
  assertEquals(r.props.Notes, { rich_text: [{ type: 'text', text: { content: 'x' } }] });
  assertEquals(r.props.Status, { status: { name: 'Won' } });
  // Full notes (100 pieces): left alone, never trimmed.
  const full = { type: 'rich_text', rich_text: Array.from({ length: 100 }, () => ({ type: 'text', text: { content: 'a' } })) };
  const z = leadProps(schema, full, 'x');
  assert(z.notesSkipped && !('Notes' in z.props));
});

Deno.test('Deal Desk text has the deal and the ask', () => {
  const b = dealDeskBody({ ...F, shoot_url: 'https://www.notion.so/abc' });
  assertEquals(b, 'Finalized by Zuhayr in Slate: Justin Lawson · Photo · Sat 12/12 4:15 PM (2 h) · Legacy West, Plano · $250 (deposit $125). Crew empty: open tickets. Shoot: https://www.notion.so/abc Note: Meet at the fountain Confirm in writing through the owner chat, contract, deposit.');
});

Deno.test('Dispatch: only with queued commands, at most every 45 s', () => {
  const now = new Date('2026-12-11T20:00:00Z');
  assert(!shouldDispatch(0, null, now));
  assert(shouldDispatch(1, null, now));
  assert(!shouldDispatch(2, { state: 'ok', at: '2026-12-11T19:59:30Z' }, now));
  assert(shouldDispatch(2, { state: 'ok', at: '2026-12-11T19:59:00Z' }, now));
  assert(shouldDispatch(1, { state: 'no-token', at: '2026-12-11T19:59:59Z' }, now));
  const [url, init] = brainDispatchRequest('https://oghbznqrrsslqutkgsaz.supabase.co', 't');
  assertEquals(url, 'https://api.github.com/repos/syed975/ninety9-crewhub/dispatches');
  assertEquals(JSON.parse(String(init.body)), { event_type: 'brain-sync', client_payload: { ref: 'oghbznqrrsslqutkgsaz' } });
});

Deno.test('auto-booked: no price in the Deal Desk note, time TBD, Slate in the Shoot notes', () => {
  const b = dealDeskBody({ ...F, auto: true, start_time: null, price: 0, deposit: 0 });
  assertEquals(/\$/.test(b), false);
  assertEquals(b.includes('time TBD'), true);
  assertEquals(b.startsWith('Auto-booked in Slate'), true);
  assertEquals(cancelProps({ Stage: { type: 'status' } }), { Stage: { status: { name: 'Cancelled' } } });
  assertEquals(cancelProps({}), null);
});

Deno.test('sameShoot: same day and lead or full name, never cancelled', () => {
  // deno-lint-ignore no-explicit-any
  const pg = (title: string, start: string, o: { lead?: string; stage?: string } = {}): any => ({ id: title, properties: {
    Shoot: { type: 'title', title: [{ plain_text: title }] }, Date: { type: 'date', date: { start, end: null } },
    Stage: { type: 'status', status: { name: o.stage ?? 'Scheduled' } }, Lead: { type: 'relation', relation: o.lead ? [{ id: o.lead }] : [] } } });
  const f = { ...F, lead_notion_id: 'ab12-cd' };
  const hit = (...p: unknown[]) => sameShoot(f, p as never)?.id ?? null;
  assertEquals(hit(pg('Justin Lawson – portraits', '2026-12-12')), 'Justin Lawson – portraits');
  assertEquals(hit(pg('Evening', '2026-12-13T01:00:00Z', { lead: 'ab12cd' })), 'Evening'); // 7 PM Central on 12/12
  assertEquals(hit(pg('Justin Lawson', '2026-12-13')), null); // another day
  assertEquals(hit(pg('Justin Other', '2026-12-12')), null); // only the first name
  assertEquals(hit(pg('Justin Lawson', '2026-12-12', { stage: 'Cancelled' })), null);
  assertEquals(sameShoot({ ...f, lead_notion_id: null }, [pg('x', '2026-12-12')] as never), null);
});
