// deno test: the Office snapshot built from a tiny fake brain (tests/brain/fixture).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { buildSnapshot, splitOptions, validateSnapshot } from '../../scripts/brain-snapshot.mjs';
import { boardFrom, validateCommand } from '../../scripts/brain-command.mjs';

const dir = new URL('./fixture', import.meta.url).pathname;
const now = new Date('2026-12-10T22:00:00Z'); // 4 PM Central

Deno.test('snapshot: shape is valid and parts come from the right files', async () => {
  const s = await buildSnapshot(dir, now);
  assertEquals(validateSnapshot(s), []);
  assertEquals(s.today, '2026-12-10');
  // Decisions: rank order, options split, "Answer in chat" has no buttons, stable keys.
  assertEquals(s.decisions.map((d: { key: string }) => d.key)[1], 'package-300');
  assert(s.decisions[0].key.startsWith('d-'));
  assertEquals(s.decisions[0].answer_in_chat, true);
  assertEquals(s.decisions[1].options[2], { label: 'Test on 3 leads', hint: '≈$170 profit' });
  // Handoffs: done ones left out; overdue flagged.
  assertEquals(s.handoffs.length, 2);
  assert(s.handoffs.find((h: { to: string; overdue: boolean }) => h.to === 'Email Manager')!.overdue);
  // Zuhayr: handoff to Syed + unticked Needs item. Claude: handoffs to chats due today or earlier.
  assertEquals(s.tasks.zuhayr.map((t: { title: string }) => t.title), ['Confirm crew for Gregory', 'Allow the preview sign-in addresses']);
  assertEquals(s.tasks.claude.map((t: { title: string }) => t.title), ['Send batch 2']);
  // Chats: newest log section wins, "Did" label joins the next line; status from dash_inputs.
  const chat = (role: string) => s.chats.find((c: { role: string }) => c.role === role)!;
  const dd = chat('Deal Desk');
  assertEquals(dd.last_line, 'Did: Sealed the Lee booking.');
  assertEquals(dd.last_at, '2026-12-10T14:30:00-06:00');
  assertEquals(dd.status, 'OK');
  assertEquals(chat('Chief of Staff').last_line, 'Did: Morning brief for Syed.');
  assertEquals(chat('Content').chat, null);
  assertEquals(s.links.missing_from_crew_json, ['Isa']);
});

Deno.test('snapshot: bad shapes are caught', () => {
  assert(validateSnapshot(null).length > 0);
  assert(validateSnapshot({ version: 1, today: 'x', tasks: {}, decisions: 'no', handoffs: [], chats: [], needs: [], links: {} }).length > 0);
  assertEquals(splitOptions('Answer in chat'), []);
});

Deno.test('snapshot: Command parts (0034) from dash_inputs, weather.json and the notes', async () => {
  const s = await buildSnapshot(dir, now);
  const cc = s.cc;
  assertEquals(validateCommand(cc), []);
  assertEquals(cc.retainers.map((r) => r.client), ['Fixture Center', 'Fixture Shop']);
  // Channels: the latest day only.
  assertEquals(cc.channels.day, '2026-12-10');
  assertEquals(cc.channels.rows.length, 1);
  // Savings: 12 leads × 5 min = 1 h → $20–25; month = both days (5 h + 1 h); build 2 h × $50–75.
  assertEquals([cc.savings.day, cc.savings.day_hours, cc.savings.day_low, cc.savings.day_high], ['2026-12-10', 1, 20, 25]);
  assertEquals([cc.savings.month_hours, cc.savings.month_high], [6, 150]);
  assertEquals([cc.savings.build_hours, cc.savings.build_low, cc.savings.build_high], [2, 100, 150]);
  assertEquals(cc.weather[1], { date: '2026-12-11', high: 66, low: 40, rain: 20, cond: 'cloudy' });
  // Brain map: one node per note, wiki links as edges, open handoffs flagged by group.
  const bm = cc.brainmap!;
  assert(bm.nodes.length >= 5 && bm.notes === bm.nodes.length);
  assert(bm.nodes.every((n) => n.id.endsWith('.md') && typeof n.g === 'string'));
  assert(bm.nodes.some((n) => n.g === 'handoff') && bm.nodes.some((n) => n.g === 'done'));
  assertEquals(bm.groups.role.label, 'Chats');
});

Deno.test('snapshot: Claude board keeps status, done ones last', () => {
  const b = boardFrom({ tasks: [
    { id: 1, title: 'Done one', owner: 'Claude', status: 'done', at: '2026-12-10T10:00:00Z' },
    { id: 2, title: 'Doing one', owner: 'Claude', status: 'doing', order: 1 },
    { id: 3, title: 'Next one', owner: 'Claude', order: 2 },
    { id: 4, title: 'Zuhayr only', owner: 'Syed' },
  ] });
  assertEquals(b.map((t) => `${t.title}:${t.status}`), ['Doing one:doing', 'Next one:todo', 'Done one:done']);
  assert(validateCommand({ retainers: 'x' }).length > 0);
  assertEquals(validateCommand(undefined), []);
});
