// Notification links (src/lib/notelink.ts, 0051): old tab links and exact links.
// Run: deno test tests/notify/
import { ITEM_IDS, parseLink } from '../../src/lib/notelink.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}
const S = '0b6c1a2e-1f00-4c7e-9a55-5d7f0e3c2b11';

Deno.test('old links still open their tab and section', () => {
  assertEquals(parseLink('?tab=hub&section=board'), { tab: 'hub', section: 'board' });
  assertEquals(parseLink('?tab=shoots'), { tab: 'shoots' });
  assertEquals(parseLink('?tab=me&section=mega'), { tab: 'me', section: 'mega' });
});

Deno.test('exact links name the shoot or the item', () => {
  assertEquals(parseLink(`?tab=schedule&shoot=${S}&section=brief`), { tab: 'schedule', section: 'brief', shoot: S });
  assertEquals(parseLink(`?tab=jobs&section=edit&ticket=${S}`), { tab: 'jobs', section: 'edit', item: { kind: 'ticket', id: S } });
  assertEquals(parseLink(`?tab=deliv&edit=${S}`), { tab: 'deliv', item: { kind: 'edit', id: S } });
  assertEquals(parseLink('?tab=salesdesk&lead=22bd352b-a6fb-4bec'), { tab: 'salesdesk', item: { kind: 'lead', id: '22bd352b-a6fb-4bec' } });
  assertEquals(parseLink(`?tab=autopilot&section=reminders&reminder=${S}`), { tab: 'autopilot', section: 'reminders', item: { kind: 'reminder', id: S } });
});

Deno.test('a push address (with n=) reads the same; junk is ignored', () => {
  assertEquals(parseLink(`?tab=schedule&shoot=${S}&n=${S}`), { tab: 'schedule', shoot: S });
  assertEquals(parseLink('?tab=jobs&ticket=a<b'), { tab: 'jobs' });
  assertEquals(parseLink('?tab=Jobs'), null);
  assertEquals(parseLink('?section=x'), null);
  assertEquals(parseLink('/jobs'), null);
  assertEquals(parseLink(null), null);
});

Deno.test('every item kind has an element id on its screen', () => {
  assertEquals(Object.keys(ITEM_IDS).sort(), ['edit', 'lead', 'reminder', 'ticket']);
});
