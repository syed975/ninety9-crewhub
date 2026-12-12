// deno test: F43 (0059) Stage from tags, pure parts.
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { lastTag, stageProps, stageShows, tagTrail, TAGS } from './stage_tags_text.ts';
import type { NotionPage } from './notion.ts';

Deno.test('tags: found in order, any case, extra spaces', () => {
  assertEquals(tagTrail('intro sent [replied] asked price [Call  Owed] ok'), '[REPLIED] [CALL OWED]');
  assertEquals(tagTrail('no tags here [maybe] REPLIED'), null);
  assertEquals(tagTrail(null), null);
  assertEquals(lastTag('[CALL OWED] then [replied]'), 'REPLIED');
  assertEquals(lastTag('[ no reply ]'), 'NO REPLY');
  assertEquals(Object.keys(TAGS).length, 8);
});

Deno.test('tags: a long Notes keeps the newest tags under 400 characters', () => {
  const t = tagTrail(Array.from({ length: 80 }, (_, i) => (i === 79 ? '[LOST]' : '[PROPOSAL SENT]')).join(' x '))!;
  assertEquals(t.length <= 400, true);
  assertEquals(t.endsWith('[LOST]'), true);
  assertEquals(lastTag(t), 'LOST');
});

Deno.test('stage write: page check and properties', () => {
  const page = (n: number | null) => ({ id: 'x', last_edited_time: 't', properties: { Stage: { type: 'number', number: n } } }) as unknown as NotionPage;
  assertEquals(stageShows(page(4), 4), true);
  assertEquals(stageShows(page(5), 4), false);
  assertEquals(stageShows(page(null), null), true);
  assertEquals(stageShows(page(null), 4), false);
  assertEquals(stageProps({ Stage: { type: 'number' } }, 7), { Stage: { number: 7 } });
  assertEquals(stageProps({ Stage: { type: 'rich_text' } }, 7), {});
  assertEquals(stageProps({ Stage: { type: 'number' } }, 13), {});
  const w = { Stage: { type: 'number' }, Warm: { type: 'checkbox' } };
  assertEquals(stageProps(w, 7), { Stage: { number: 7 }, Warm: { checkbox: true } });
  assertEquals(stageProps(w, 0), { Stage: { number: 0 }, Warm: { checkbox: false } });
  assertEquals(stageProps(w, 4), { Stage: { number: 4 } });
});
