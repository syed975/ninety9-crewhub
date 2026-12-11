// deno test: Notion Booking Intake page → booking_intake (owner + partner) and the owner-only row.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { intakeRows } from './booking_map.ts';
import type { NotionPage } from './notion.ts';

const text = (t: string) => ({ type: 'rich_text', rich_text: [{ plain_text: t }] });
const page = {
  id: 'intake-1', url: 'https://www.notion.so/intake1', last_edited_time: '2026-12-10T00:00:00.000Z',
  properties: {
    'Your name': { type: 'title', title: [{ plain_text: 'Dana Lee' }] },
    'Business or organization': text('Lee Dental'),
    Service: { type: 'select', select: { name: 'Photo + Video' } },
    Date: { type: 'date', date: { start: '2026-12-20T18:00:00.000-06:00' } },
    'Start time': text(''),
    'End time': text('9 PM'),
    Location: text('Plano'),
    Status: { type: 'status', status: { name: 'New' } },
    Deliverables: { type: 'multi_select', multi_select: [{ name: 'Highlight video' }, { name: 'Edited photos' }] },
    Shoot: { type: 'relation', relation: [] },
    Submitted: { type: 'created_time', created_time: '2026-12-09T15:00:00.000Z' },
    Budget: { type: 'select', select: { name: '$500 to $1000' } },
    Routed: text('Quoted $900'),
    Email: { type: 'email', email: 'dana@example.test' },
    Phone: { type: 'phone_number', phone_number: '555-0100' },
  },
} as unknown as NotionPage;

Deno.test('intake: public row has no money or contact details', () => {
  const { pub, priv } = intakeRows(page);
  assertEquals(pub.client, 'Dana Lee');
  assertEquals(pub.service, 'Photo + Video');
  assertEquals(pub.day, '2026-12-20');
  assertEquals(pub.start_time, '6 PM'); // from the Date when the time box is empty
  assertEquals(pub.end_time, '9 PM');
  assertEquals(pub.deliverables, ['Highlight video', 'Edited photos']);
  assertEquals(pub.shoot_linked, false);
  const flat = JSON.stringify(pub);
  for (const secret of ['$500', 'Quoted', 'dana@', '555-0100']) assert(!flat.includes(secret), `public row leaks ${secret}`);
  assertEquals(priv.budget, '$500 to $1000');
  assertEquals(priv.routed, 'Quoted $900');
  assertEquals(priv.email, 'dana@example.test');
});

Deno.test('intake: missing properties are empty, not errors', () => {
  const { pub, priv } = intakeRows({ id: 'x', last_edited_time: '2026-12-10T00:00:00Z', properties: {} } as unknown as NotionPage);
  assertEquals(pub.client, null);
  assertEquals(pub.day, null);
  assertEquals(pub.deliverables, []);
  assertEquals(pub.notion_url, 'https://www.notion.so/x');
  assertEquals(priv.budget, null);
});
