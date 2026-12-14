// F58 (0069): the Stats page's gauge, percent and change helpers (src/lib/statsmath.ts).
import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { arc, arcPoint, change, frac, pct, spark, usd, usdShort } from '../../../src/lib/statsmath.ts';

Deno.test('pct: whole percent, null without a whole', () => {
  assertEquals(pct(1, 3), 33);
  assertEquals(pct(2, 3), 67);
  assertEquals(pct(5, 0), null);
  assertEquals(pct(null, 10), null);
});

Deno.test('frac: 0..1, capped at the goal', () => {
  assertEquals(frac(6000, 12000), 0.5);
  assertEquals(frac(15000, 12000), 1);
  assertEquals(frac(100, 0), 0);
  assertEquals(frac(-5, 100), 0);
});

Deno.test('change: arrows, percents and points', () => {
  assertEquals(change(125, 100), { dir: 'up', text: '▲ 25%' });
  assertEquals(change(90, 100), { dir: 'down', text: '▼ 10%' });
  assertEquals(change(5, 0), { dir: 'up', text: '▲ new' });
  assertEquals(change(40, 40), { dir: 'flat', text: 'same' });
  assertEquals(change(55, 50, true), { dir: 'up', text: '▲ 5 pts' });
  assertEquals(change(null, 50), { dir: 'none', text: '' });
  assertEquals(change(-200, -100), { dir: 'down', text: '▼ 100%' });
});

Deno.test('usd and usdShort', () => {
  assertEquals(usd(12400.4), '$12,400');
  assertEquals(usd(-300), '-$300');
  assertEquals(usd(null), '—');
  assertEquals(usdShort(12000), '$12K');
  assertEquals(usdShort(12460), '$12.5K');
  assertEquals(usdShort(950), '$950');
  assertEquals(usdShort(2500000), '$2.5M');
});

Deno.test('arc: half circle from the left, empty at 0', () => {
  assertEquals(arc(0), '');
  assertEquals(arc(1), 'M 10 60 A 50 50 0 0 1 110 60');
  assertEquals(arc(0.5), 'M 10 60 A 50 50 0 0 1 60 10');
  assertEquals(arcPoint(0.5), [60, 10]);
  assertEquals(arcPoint(2), [110, 60]);
});

Deno.test('spark: scaled into the box, flat in the middle', () => {
  assertEquals(spark([0, 10], 80, 24), '0,22 80,2');
  assertEquals(spark([3, 3, 3], 80, 24), '0,12 40,12 80,12');
  assertEquals(spark([], 80, 24), '');
});
