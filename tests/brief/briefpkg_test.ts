// Job brief helpers (src/lib/briefpkg.ts): price-book "includes" → deliverables, call time.
// Run: deno test tests/brief/
import { callTime, delivLine, delivShort, pkgDeliverables } from '../../src/lib/briefpkg.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

// The includes text of every package in the brain's Pricing/price-book.json (12/10, v2).
Deno.test('provider package', () => {
  const f = pkgDeliverables('3-hr on-site shoot, 1 intro video 60–90 sec, 4 reels, 15 edited photos, 2 revision rounds');
  assertEquals(f.revisions, 2);
  assertEquals(f.deliverables.map(delivLine), ['1 Long form · 60–90 sec · 16:9 · MP4', '4 Short form · 9:16 · MP4', '15 Photos · JPG, edited']);
});
Deno.test('lawyer starter: reels with length, bio video, headshots', () => {
  const f = pkgDeliverables('4-hr shoot, 8 legal-tip reels (30–60 sec), 1 attorney bio video 60–90 sec, 10 headshots');
  assertEquals(f.deliverables.map(delivLine), ['8 Short form · 30–60 sec · 9:16 · MP4', '1 Long form · 60–90 sec · 16:9 · MP4', '10 Photos · 4:5 · Headshots, JPG retouched']);
});
Deno.test('real estate: HDR photos, walkthrough reel, drone', () => {
  assertEquals(pkgDeliverables('25–35 edited HDR photos, 48h delivery').deliverables.map(delivLine), ['25–35 Photos · JPG, edited']);
  assertEquals(pkgDeliverables('25–35 HDR photos + 60-sec walkthrough reel').deliverables.map(delivLine),
    ['25–35 Photos · JPG, edited', '1 Short form · 60 sec walkthrough · 9:16 · MP4']);
  assertEquals(pkgDeliverables('photos + walkthrough reel + drone exteriors (1 site)').deliverables.map((d) => d.kind), ['Photos', 'Photos']);
});
Deno.test('monthly plans', () => {
  const e = pkgDeliverables('2 shoots (2 hrs each)/mo, 10 reels, 30 photos, captions + posting calendar');
  assertEquals(e.captions, true);
  assertEquals(delivShort(e.deliverables), '10 short form 9:16, 30 photos');
  const g = pkgDeliverables('2 shoots (3 hrs each)/mo, 12 reels, 1 video 1–3 min, 40 photos, posting on 2 platforms + monthly Google Business posts');
  assertEquals(delivShort(g.deliverables), '12 short form 9:16, 1 long form 16:9, 40 photos');
  assertEquals(delivShort(pkgDeliverables('2-hr shoot, 4 reels, 15 food/space photos').deliverables), '4 short form 9:16, 15 photos');
  assertEquals(delivShort(pkgDeliverables('1 shoot (3 hrs)/mo, 6 legal-tip reels/mo').deliverables), '6 short form 9:16');
});
Deno.test('call time', () => {
  assertEquals(callTime('1:30 PM', '2 PM', 15), { time: '1:30 PM', how: 'start 2 PM' });
  assertEquals(callTime(null, '2 PM', 15), { time: '1:45 PM', how: '15 min before the 2 PM start' });
  assertEquals(callTime(null, '10 AM', 45), { time: '9:15 AM', how: '45 min before the 10 AM start' });
  assertEquals(callTime(null, null, 15), null);
});
