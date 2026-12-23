// deno test: F72 (0086) focus list and "Decided by agents" parsers (scripts/brain-focus.mjs).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { decidedFrom, focusFrom, isDecision, validateFocus } from '../../scripts/brain-focus.mjs';
import { buildSnapshot, validateSnapshot } from '../../scripts/brain-snapshot.mjs';

const dir = new URL('./fixture', import.meta.url).pathname;

Deno.test('focus: numbered items, bold title, rest is the detail, updated time', async () => {
  const f = focusFrom(await Deno.readTextFile(`${dir}/Sales/Zuhayr focus list.md`))!;
  assertEquals(f.updated, '2026-12-10 8:00 PM (BRAIN)');
  assertEquals(f.updated_at, '2026-12-10T20:00:00-06:00');
  assertEquals(f.items.length, 4);
  assertEquals(f.items[0], { n: 1, title: 'Fixture Client: call Tue 12/15, 4:00-4:20 PM ($1,200/mo)',
    detail: 'Prep Desk sends you the brief 12/14. On the call, ask for a start date.' });
  // Colon inside the bold part is dropped from the title.
  assertEquals(f.items[1].title, 'Sign-ins (one-time, about 20 min)');
  assertEquals(f.items[1].detail, 'Instagram in the Claude app browser, plus the cloud sign-in card.');
  // Only the first bold part is the title; later bold text is plain detail.
  assertEquals(f.items[3].title, 'Create the "Fixture Sender" scheduled task');
  assertEquals(f.items[3].detail, '(prompt in Systems/Prompts) and restart the Texter. Auto mode won\'t let BRAIN do these two.');
  // "Not on this list anymore" is not an item.
  assert(!f.items.some((x) => /Old Lead/.test(x.title + x.detail)));
  assertEquals(validateFocus({ focus: f }), []);
});

Deno.test('focus: cap 5, done items left out, missing file is null', () => {
  const text = ['---', 'updated: 2026-12-10', '---', ...Array.from({ length: 7 }, (_, i) => `${i + 1}. **Item ${i + 1}** do it`), '8. ~~**Gone** done~~'].join('\n');
  const f = focusFrom(text)!;
  assertEquals(f.items.map((x) => x.title), ['Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5']);
  assertEquals(f.updated_at, '2026-12-10T00:00:00-06:00');
  assertEquals(focusFrom(null), null);
  assertEquals(focusFrom('1. **One**\n   more on the next line\n2. Two plain')!.items,
    [{ n: 1, title: 'One', detail: 'more on the next line' }, { n: 2, title: 'Two plain', detail: null }]);
  assert(validateFocus({ focus: { items: Array(6).fill({ n: 1, title: 'x', detail: null }) } }).length > 0);
});

Deno.test('decided: decision lines from today and yesterday, newest first, 48 h, max 20', () => {
  const now = new Date('2026-12-22T22:00:00Z'); // 4 PM Central
  const today = [
    '# Logs 2026-12-22',
    '## Deal Desk, 9:30 AM run',
    '- **Afridi:** marked Lost, no reply since 12/1.',
    '- **Live rows: 11** · **Booked: 0** · **$ open: $20,285**',
    '- Read the inbox.',
    '## Closer (Thumbtack), 1:35 PM',
    '- Quoted $300 to Nidhi R. and asked about the start time.',
    '  - Skipped Brian W. (fee, week over budget).',
    '## Night Prep, 12:08 AM run: CLAIM',
    '- Other lanes: please skip these.',
    '## Restored by Systems Manager 12/22 8:55 PM: no comma time here',
    '- Booked the Lee shoot.',
  ].join('\n');
  const yesterday = ['## Deal Desk, 3:00 PM', '- Released the hold on 12/24.'].join('\n');
  const old = ['## Deal Desk, 3:00 PM', '- Approved an old thing.'].join('\n'); // 49 h back: out
  const d = decidedFrom([{ day: '2026-12-20', text: old }, { day: '2026-12-21', text: yesterday }, { day: '2026-12-22', text: today }], now);
  assertEquals(d.map((x) => x.agent), ['Closer', 'Closer', 'Deal Desk', 'Deal Desk']);
  assertEquals(d[0], { agent: 'Closer', at: '2026-12-22T13:35:00-06:00', text: 'Quoted $300 to Nidhi R. and asked about the start time.' });
  assertEquals(d[2].text, 'Afridi: marked Lost, no reply since 12/1.');
  assertEquals(d[3].at, '2026-12-21T15:00:00-06:00');
  // Tallies ("Booked: 0") are not decisions; a header without "<Agent>, <time>" starts no section.
  assertEquals(d[3].text, 'Released the hold on 12/24.');
  assert(!d.some((x) => /Live rows|old thing|skip these/.test(x.text)));
  const many = ['## Deal Desk, 1:00 PM', ...Array.from({ length: 30 }, (_, i) => `- Quoted lead ${i}.`)].join('\n');
  assertEquals(decidedFrom([{ day: '2026-12-22', text: many }], now).length, 20);
  assertEquals(validateFocus({ decided: d }), []);
});

Deno.test('decided: word rules', () => {
  assert(isDecision('Samuel booked the Apr 10 wedding'));
  assert(isDecision('Decided to wait until Monday'));
  assert(isDecision('marked as lost'));
  assert(!isDecision('**Booked: 0** · Moved forward: 5'));
  assert(!isDecision('Rebooking later')); // whole words only
});

Deno.test('snapshot: carries focus and decided', async () => {
  const s = await buildSnapshot(dir, new Date('2026-12-10T22:00:00Z'));
  assertEquals(validateSnapshot(s), []);
  assertEquals(s.focus!.items.length, 4);
  assert(Array.isArray(s.decided));
});
