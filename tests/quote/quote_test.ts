// src/lib/quote.ts must give the same answers as the brain's quote.py, to the cent.
// cases.json is quote.py's own --json output (scripts/quote-cases.py). Run:
//   deno test --node-modules-dir=none tests/
import { charm, pyRound, quote, type PriceBook } from '../../src/lib/quote.ts';

import fixture from './price-book.json' with { type: 'json' };
import data from './cases.json' with { type: 'json' };

const book = fixture.book as unknown as PriceBook;

function eq(a: unknown, b: unknown, where: string): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${where}\n  quote.ts: ${JSON.stringify(a)}\n  quote.py: ${JSON.stringify(b)}`);
}

// Python prints a whole-dollar float as "1,350.0" and 535.5 as "535.5"; quote.ts prints
// "1,350" and "535.50". Same number, so the client text is compared with that one difference evened out.
const pyText = (s: string) => s.replace(/\$([\d,]+)\.(\d+)/g, (_, i: string, d: string) => (/^0+$/.test(d) ? `$${i}` : `$${i}.${d.padEnd(2, '0')}`));

// deno-lint-ignore no-explicit-any
for (const c of data.cases as any[]) {
  Deno.test(`quote.py parity: ${c.name}`, () => {
    const got = quote(book, c.text, c.fields, c.today);
    const exp = c.expected;
    for (const k of ['status', 'type', 'mode', 'assumed', 'ask_client']) eq((got as never)[k], exp[k], `${c.name}: ${k}`);
    eq(got.options.length, exp.options.length, `${c.name}: number of options`);
    got.options.forEach((o, i) => {
      const e = exp.options[i];
      for (const k of ['name', 'per', 'includes', 'recommended', 'notes', 'verdict', 'fits_budget']) eq((o as never)[k], e[k], `${c.name}: option ${i + 1} ${k}`);
      // Money: exact equality of the numbers (cents-exact and beyond).
      for (const k of ['price', 'cost', 'profit', 'margin']) {
        if ((o as never)[k] !== e[k]) throw new Error(`${c.name}: option ${i + 1} ${k} ${(o as never)[k]} != ${e[k]}`);
      }
    });
    eq(got.client_text, pyText(exp.client_text), `${c.name}: client_text`);
  });
}

Deno.test('pyRound matches Python round() on ties', () => {
  eq([pyRound(0.5), pyRound(1.5), pyRound(2.5), pyRound(-0.5)], [0, 2, 2, -0], 'round()');
  eq([pyRound(0.125, 2), pyRound(0.375, 2), pyRound(0.335, 2), pyRound(0.4567, 2)], [0.12, 0.38, 0.34, 0.46], 'round(x, 2)');
});

Deno.test('charm: ends in 5, down when the floor allows', () => {
  eq([charm(1300, book, 0), charm(1300, book, 1296), charm(260, book, 0), charm(3, book, 0)], [1295, 1345, 245, 20], 'charm');
});
