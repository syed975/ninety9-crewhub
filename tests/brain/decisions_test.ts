// deno test: Decisions follow Today.md (F60, 0071). What Zuhayr closed in Today.md leaves Slate.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { decisionsFrom, sameDecision, todayDecisions } from '../../scripts/brain-snapshot.mjs';

// The 12/13 shape: dash_inputs.json still had 8 rows after Today.md was cleaned to 6.
const inputs = {
  decisions: [
    { id: 'overlap-1212-1213', rank: 1, decision: 'Clashes behind the locked jobs: Swapnil Sat 6:30 PM ($300), TW $600 / KS $300 Sun evening. Juvsionz is on Craigslist party + Gregory', options: 'Release them · Add second shooter' },
    { id: 'package-300', rank: 2, decision: '$300 two-hour package for "Under $250" leads', options: 'Yes · No · Test on 3 leads' },
    { id: 'diana-1212', rank: 3, decision: 'Diana H., Sat 12/12 7 PM (booked): who shoots?', options: 'Hayyan · Siraj' },
    { id: 'second-crew', rank: 4, decision: 'Post the second crew opening ($25/hr)?', options: 'Yes · Not yet' },
    { id: 'elevation-past', rank: 5, decision: 'Elevation 12/6 and 12/8 still "Scheduled": did they happen? Are Isa, Areiq, Josefa crew?', options: 'Yes · No' },
    { id: 'invoices', rank: 6, decision: 'Invoices: were ICF Oct ($2,350) and IANT Oct ($500) sent? EIN correction sent?', options: 'Answer in chat' },
  ],
};
const today = `# Today

## Decisions waiting on Syed
_Cleaned 12/13 9:55 PM by main BRAIN with Zuhayr: anything that already happened was closed._
0. ~~OK today's 5 audits~~ OK'd 12/11.
1. **$300 two-hour package for "Under $250" leads** (the approved price book lists it). Yes / no / try on 3 leads.
2. **Second crew member ($25/hr):** post the opening? (Julian is off the crew as of 12/13; Siraj joined.)
3. **Business admin:** Were the ICF Oct ($2,350) and IANT Oct ($500) invoices sent? EIN correction sent?
4. **William Matheny Month 1 (Thu 12/10):** did it happen?

Closed 12/13 (Zuhayr): Sunday 12/13 jobs did not happen. Diana shot by Hayyan. Elevation 12/6 and 12/8 happened.

## Shoots, next 7 days
- not a decision
`;

Deno.test('decisions: Today.md open items, struck-through and other sections left out', () => {
  const live = todayDecisions(today)!;
  assertEquals(live.length, 4);
  assert(live[0].startsWith('$300 two-hour package'));
  assert(!live.some((t) => /audits|not a decision|Closed 12\/13/.test(t)));
  assertEquals(todayDecisions('# Today\n\nNo section here'), null);
  assertEquals(todayDecisions(null), null);
});

Deno.test('decisions: only rows still open in Today.md; new Today items come in; closed ones drop', () => {
  const d = decisionsFrom(inputs, today);
  assertEquals(d.map((x: { key: string }) => x.key).slice(0, 3), ['package-300', 'second-crew', 'invoices']);
  assertEquals(d.length, 4);
  assert(d[3].key.startsWith('t-') && d[3].answer_in_chat && /Matheny/.test(d[3].text));
  for (const gone of ['overlap-1212-1213', 'diana-1212', 'elevation-past']) assert(!d.some((x: { key: string }) => x.key === gone), gone);
  // the options of a kept row stay
  assertEquals(d[0].options.map((o: { label: string }) => o.label), ['Yes', 'No', 'Test on 3 leads']);
});

Deno.test('decisions: no Decisions section → every dash_inputs row, as before; empty section → none', () => {
  assertEquals(decisionsFrom(inputs, null).length, 6);
  assertEquals(decisionsFrom(inputs, '# Today\n').length, 6);
  assertEquals(decisionsFrom(inputs, '## Decisions waiting\n_All clear._\n\n## Next\n').length, 0);
});

Deno.test('decisions: matching is by shared words, not exact text', () => {
  assert(sameDecision('Post the second crew opening ($25/hr)?', 'Second crew member ($25/hr): post the opening?'));
  assert(!sameDecision('Diana H., Sat 12/12 7 PM (booked): who shoots?', 'William Matheny Month 1 (Thu 12/10): did it happen?'));
  assert(!sameDecision('Elevation 12/6 and 12/8 still "Scheduled": did they happen? Are Isa, Areiq, Josefa crew?',
    'Second crew member ($25/hr): post the opening? (Julian is off the crew as of 12/13; Siraj joined.)'));
});
