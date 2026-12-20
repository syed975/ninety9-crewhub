// deno test: F61 lead cleanup selectors (stale, duplicates), normalizing and Notes lines.
// Fixtures only: made-up businesses shaped like the real Leads rows (Status / Stage / Notes styles).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import {
  appendNotes, bizDomain, canMarkLost, cleanLeadOf, type CleanLead, dupLine, fieldProps, lastTouch, mergedLine, missingFields,
  normName, notesDates, planCleanup, selectDuplicates, staleLine, staleSkip,
} from './lead_cleanup.ts';
import type { NotionPage } from './notion.ts';

const TODAY = '2026-12-13';
const none = { dealIds: new Set<string>() };
let n = 0;
function lead(p: Partial<CleanLead>): CleanLead {
  n += 1;
  return {
    id: `0000000${n}-aaaa-bbbb-cccc-00000000000${n}`.slice(0, 36), url: `https://www.notion.so/p${n}`, title: `Fixture ${n}`,
    created: '2026-11-01T15:00:00.000Z', status: 'Contacted', dealStage: null, heat: 4, warm: false, source: 'Cold email or DM',
    ownerChat: null, referredBy: null, jobValue: null, followUp: '2026-11-05', notes: 'IG @fixture · DM Batch 1 #4', email: null,
    phone: null, contact: null, contactedAt: null, ...p,
  };
}

Deno.test('normName: lowercase, no punctuation, no LLC / Inc / the, & = and', () => {
  assertEquals(normName('The Contractor Consultants, LLC'), 'contractor consultants');
  assertEquals(normName("Pari's Medspa (Little Elm)"), 'paris medspa little elm');
  assertEquals(normName('Duck & Buns'), normName('Duck and Buns'));
  assertEquals(normName('Carter Law Group, PC'), normName('Carter Law Group PC'));
  assertEquals(normName('Inc.'), null);
  assertEquals(normName(''), null);
});

Deno.test('bizDomain: mailbox providers, Craigslist and our own domain are never a match', () => {
  assertEquals(bizDomain('Frisco@Flourish.Dental'), 'flourish.dental');
  for (const e of ['a@gmail.com', 'b@yahoo.com', 'c@aol.com', 'd@hotmail.com', 'e@outlook.com', 'x@gigs.craigslist.org', 'z@ninety9studios.com']) {
    assertEquals(bizDomain(e), null, e);
  }
  assertEquals(bizDomain('not an email'), null);
});

Deno.test('notesDates: ISO, M/D, M/D/YYYY, month names; prices and 24/7 are not dates', () => {
  const d = notesDates('11/18: IG DM sent. 2026-12-04 audit. Re-sent 11/29/2026. Hyrox Nov 18. Open 24/7, $55-65K, 1/2 off', TODAY);
  assert(d.includes('2026-11-18') && d.includes('2026-12-04') && d.includes('2026-11-29'));
  assert(!d.some((x) => x.endsWith('-24-07')));
  assertEquals(notesDates('emailed 12/20', '2027-01-05'), ['2026-12-20']); // read in January: last December
});

Deno.test('lastTouch: latest of created, first seen contacted and dates in Notes', () => {
  assertEquals(lastTouch(lead({ created: '2026-11-11T15:00:00Z', notes: 'DM 11/11 (no reply), bump 11/23' }), TODAY), '2026-11-23');
  assertEquals(lastTouch(lead({ created: '2026-11-11T15:00:00Z', notes: 'DM Batch 1 #4', contactedAt: '2026-11-20T03:00:00Z' }), TODAY), '2026-11-19');
  assertEquals(lastTouch(lead({ created: '2026-11-12T03:00:00Z', notes: '' }), TODAY), '2026-11-11'); // Central day
});

Deno.test('stale: contacted, no reply, last touch over 30 days ago', () => {
  assertEquals(staleSkip(lead({ notes: 'IG @x · DM Batch 1 #4' }), none, TODAY), null);
  assertEquals(staleSkip(lead({ status: 'New', heat: 4, notes: 'LinkedIn connect sent 11/2' }), none, TODAY), 'not contacted'); // New = research
  assertEquals(staleSkip(lead({ notes: 'DM 11/11, bump 11/14' }), none, TODAY), 'touched in 30 days'); // 29 days
  assertEquals(staleSkip(lead({ notes: 'DM 11/12' }), none, TODAY), null); // 31 days
});

Deno.test('stale: conservative skips', () => {
  const cases: [Partial<CleanLead>, string][] = [
    [{ status: 'New', heat: 1 }, 'not contacted'],
    [{ status: 'Lost' }, 'already lost'],
    [{ status: 'Proposal sent' }, 'not contacted'],
    [{ dealStage: 'Quoted' }, 'deal'],
    [{ warm: true }, 'replied'],
    [{ heat: 6 }, 'replied'],
    [{ jobValue: 700 }, 'quoted'],
    [{ notes: 'DM 11/1 [REPLIED] asked for prices' }, 'replied'],
    [{ notes: 'DM 11/1 [NO REPLY] REPLIED "Yes" to content ideas' }, 'reply sign in notes'],
    [{ notes: 'Touch 1 IG DM 11/1 (auto-reply, seen)' }, 'reply sign in notes'],
    [{ notes: 'Email sent 11/1 · community event' }, 'reply sign in notes'],
    [{ title: 'Edwards Floral – REFERRAL PARTNER' }, 'reply sign in notes'],
    [{ source: 'Referral' }, 'warm source'],
    [{ referredBy: 'Kamran' }, 'warm source'],
    [{ ownerChat: 'Zuhayr' }, 'Zuhayr has it'],
    [{ followUp: '2026-12-13' }, 'follow-up ahead'],
    [{ followUp: '2027-01-11' }, 'follow-up ahead'],
    [{ notes: 'DM 11/1 · William Matheny' }, 'protected'],
    [{ contact: 'Nida Wood' }, 'protected'],
    [{ title: 'Mahnoor Khan – wedding' }, 'protected'],
    [{ notes: 'DM 11/1\n[LOST] No reply 30+ days (Slate cleanup 2026-12-12)' }, 'already cleaned'],
  ];
  for (const [p, why] of cases) assertEquals(staleSkip(lead(p), none, TODAY), why, JSON.stringify(p));
  const l = lead({});
  assertEquals(staleSkip(l, { dealIds: new Set([l.id.replace(/-/g, '')]) }, TODAY), 'deal');
});

Deno.test('duplicates: same name / email / phone; keeper is the oldest; notes and fields merge', () => {
  const a = lead({ title: 'OpenRoad Insurance', created: '2026-11-18T10:00:00Z' });
  const b = lead({ title: 'OpenRoad Insurance', created: '2026-11-19T10:00:00Z', email: 'hi@openroad.example' });
  const c = lead({ title: 'Openroad Insurance LLC', created: '2026-11-20T10:00:00Z' });
  const d = lead({ title: 'Calibrate Pilates (McKinney, just opened)', created: '2026-12-03T10:00:00Z', phone: '(469) 473-0000' });
  const e = lead({ title: 'Calibrate Pilates Studio (new studio)', created: '2026-12-09T10:00:00Z', status: 'New', heat: 1, phone: '469-473-0000' });
  const solo = lead({ title: 'Solo Cafe', email: 'solo@gmail.com' });
  const other = lead({ title: 'Other Cafe', email: 'other@gmail.com' });
  const { groups, review } = selectDuplicates([c, b, a, d, e, solo, other], none);
  assertEquals(review, []);
  assertEquals(groups.length, 2);
  const g1 = groups.find((g) => g.keeper.id === a.id)!;
  assertEquals(g1.dups.map((x) => x.id).sort(), [b.id, c.id].sort());
  assert(groups.some((g) => g.keeper.id === d.id && g.dups[0].id === e.id && g.keys.includes('phone:4694730000')));
  assertEquals(missingFields(a, b), { Email: 'hi@openroad.example' });
  assertEquals(missingFields(b, a), {});
});

Deno.test('duplicates: review instead of merge when a newer page has its own reply or deal, domain-only, or protected', () => {
  const won = lead({ title: 'Velocity Sim Racing Lounge (Dallas)', status: 'Won', created: '2026-11-17T10:00:00Z', email: 'v@velocity.example' });
  const meet = lead({ title: 'Velocity Sim Racing Lounge', status: 'Meeting booked', created: '2026-11-18T10:00:00Z', email: 'v@velocity.example' });
  const ch1 = lead({ title: 'Frisco Chamber (ribbon cuttings)', email: 'a@chamber.example' });
  const ch2 = lead({ title: 'Frisco Chamber Gala, Mar 5', email: 'b@chamber.example' });
  const p1 = lead({ title: 'Wood Sanchez wedding', created: '2026-11-01T10:00:00Z' });
  const p2 = lead({ title: 'Wood Sanchez Wedding', created: '2026-11-02T10:00:00Z' });
  // The deal page is the OLDER one and the cold copy newer: fine to merge into the deal page.
  const deal = lead({ title: 'Allen Dental Lounge', dealStage: 'Booked', created: '2026-11-18T10:00:00Z' });
  const cold = lead({ title: 'Allen Dental Lounge', created: '2026-11-30T10:00:00Z' });
  const { groups, review } = selectDuplicates([won, meet, ch1, ch2, p1, p2, deal, cold], none);
  assertEquals(review.map((r) => r.reason).sort(),
    ['More than one page has its own reply or deal', 'Protected lead', 'Same website only: check by hand']);
  assertEquals(groups.map((g) => [g.keeper.id, g.dups.map((x) => x.id)]), [[deal.id, [cold.id]]]);
  // Lost pages and pages already cleaned are left out.
  const lost = lead({ title: '6 Stones Mission Network', status: 'Lost', created: '2026-11-18T10:00:00Z' });
  const live = lead({ title: '6 Stones Mission Network', created: '2026-11-19T10:00:00Z' });
  assertEquals(selectDuplicates([lost, live], none).groups, []);
});

Deno.test('plan: duplicates first, stale from the rest, keeper touch counts its duplicates', () => {
  const keeper = lead({ title: 'Boho Med Spa', created: '2026-11-01T10:00:00Z', notes: 'DM 11/1' });
  const dup = lead({ title: 'Boho Med Spa', created: '2026-11-30T10:00:00Z', notes: 'emailed 11/30' });
  const quiet = lead({ title: 'Quiet Cafe', notes: 'DM 11/2' });
  const fresh = lead({ title: 'Fresh Cafe', created: '2026-12-01T10:00:00Z', notes: 'DM 12/1' });
  const p = planCleanup([keeper, dup, quiet, fresh], none, TODAY);
  assertEquals(p.counts, { stale: 1, duplicates: 1, groups: 1, review: 0, scanned: 4 });
  assertEquals(p.stale.map((s) => s.id), [quiet.id]);
  assert(p.stale[0].reason.startsWith('No reply since 2026-11-02'));
  assertEquals(p.skipped['touched in 30 days'], 2);
});

Deno.test('Notes lines and Notion properties', () => {
  assertEquals(staleLine(TODAY), '[LOST] No reply 30+ days (Slate cleanup 2026-12-13)');
  assertEquals(dupLine({ title: 'Boho Med Spa', url: 'https://www.notion.so/x' }), '[LOST] Duplicate of Boho Med Spa https://www.notion.so/x');
  const m = mergedLine({ title: 'Boho', url: 'u', notes: 'old [LOST] tag' }, TODAY);
  assert(m.startsWith('[MERGED 2026-12-13] From duplicate Boho u: ') && !m.includes('[LOST]'));
  const notes = { type: 'rich_text', rich_text: [{ type: 'text', text: { content: 'a' }, plain_text: 'a', href: null, annotations: {} }] };
  assertEquals(appendNotes(notes, 'b'), { rich_text: [{ type: 'text', text: { content: 'a' }, annotations: {} }, { type: 'text', text: { content: '\nb' } }] });
  assertEquals(appendNotes(undefined, 'b'), { rich_text: [{ type: 'text', text: { content: 'b' } }] });
  const schema = { Email: { type: 'email' }, Phone: { type: 'phone_number' }, Contact: { type: 'rich_text' } };
  assertEquals(fieldProps(schema, { Email: 'a@b.example', Contact: 'Sam' }),
    { Email: { email: 'a@b.example' }, Contact: { rich_text: [{ type: 'text', text: { content: 'Sam' } }] } });
  assert(canMarkLost({ Status: { type: 'select', select: { options: [{ name: 'New' }, { name: 'Lost' }] } } }));
  assert(!canMarkLost({ Status: { type: 'select', select: { options: [{ name: 'New' }] } } }));
});

Deno.test('cleanLeadOf: a Leads page → CleanLead', () => {
  const sel = (name: string | null) => ({ type: 'select', select: name ? { name } : null });
  const page = {
    id: 'p-1', url: 'https://www.notion.so/p1', created_time: '2026-11-11T15:12:45.000Z', last_edited_time: '2026-12-10T00:00:00.000Z',
    properties: {
      Business: { type: 'title', title: [{ plain_text: 'Fixture Med Spa' }] }, Status: sel('Contacted'), 'Deal stage': sel(null),
      Stage: { type: 'number', number: 5 }, Warm: { type: 'checkbox', checkbox: false }, Source: sel('Cold email or DM'),
      'Owner chat': sel(null), 'Referred by': sel(null), 'Job value': { type: 'number', number: null },
      'Next follow-up': { type: 'date', date: { start: '2026-11-30' } }, Notes: { type: 'rich_text', rich_text: [{ plain_text: 'IG DM 11/11' }] },
      Email: { type: 'email', email: null }, Phone: { type: 'phone_number', phone_number: '(214) 555-0100' },
      Contact: { type: 'rich_text', rich_text: [] },
    },
  } as unknown as NotionPage;
  const l = cleanLeadOf(page, '2026-11-20T00:00:00Z');
  assertEquals([l.title, l.status, l.heat, l.followUp, l.phone, l.contact, l.contactedAt, l.created],
    ['Fixture Med Spa', 'Contacted', 5, '2026-11-30', '(214) 555-0100', null, '2026-11-20T00:00:00Z', '2026-11-11T15:12:45.000Z']);
});
