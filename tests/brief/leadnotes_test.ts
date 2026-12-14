// Lead notes panel (src/lib/leadnotes.ts, 0051): intake answers → lines → brief fields.
// Run: deno test tests/brief/
import { guessField, noteLines } from '../../src/lib/leadnotes.ts';

function assertEquals(a: unknown, b: unknown): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
}

Deno.test('numbered answers on one line split into lines', () => {
  assertEquals(noteLines('1) 2100 Legacy Dr, Plano TX 2) 6-9 PM 3) Dana 972-555-0133'),
    ['2100 Legacy Dr, Plano TX', '6-9 PM', 'Dana 972-555-0133']);
  assertEquals(noteLines('Venue: The Grand\n\n- must-have: ring exchange\n'), ['Venue: The Grand', 'must-have: ring exchange']);
  assertEquals(noteLines(null), []);
});

Deno.test('each line goes to the field it reads like', () => {
  assertEquals(guessField('2100 Legacy Dr, Plano TX'), 'address');
  assertEquals(guessField('Lockbox on the front door, code 4410'), 'access');
  assertEquals(guessField('Posting on IG and TikTok'), 'platforms');
  assertEquals(guessField('Family names: Ahmed, Sara, Omar'), 'must_people');
  assertEquals(guessField('Top 3 services: implants, whitening, Invisalign'), 'featured');
  assertEquals(guessField('Must-have shots: first look, cake cut'), 'must_shots');
  assertEquals(guessField('Nikah at 5, mehndi the night before'), 'cultural');
  assertEquals(guessField('https://www.instagram.com/reel/abc'), 'refs');
  assertEquals(guessField('Deadline is the 20th'), 'editor_notes');
});
