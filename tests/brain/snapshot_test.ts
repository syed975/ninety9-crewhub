// deno test: the Office snapshot built from a tiny fake brain (tests/brain/fixture).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { buildSnapshot, splitOptions, validateSnapshot } from '../../scripts/brain-snapshot.mjs';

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
