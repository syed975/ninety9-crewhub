// The Lead's Notes in the brief editor (0051, Zuhayr only): the client's intake answers
// (brain Sales/Quote and close.md) split into lines, each with the brief field it most likely
// belongs in. Pure: no DOM, so tests/brief can run it in Deno.
// The read is leadNotes() in brief.ts.

export interface LeadNotes { business?: string; notes?: string | null; url?: string; missing?: boolean }

/** Brief fields a line can be copied into, in the order the editor shows them. */
export const COPY_FIELDS = [
  ['address', 'Address'], ['access', 'Access'], ['platforms', 'Posting on'],
  ['must_shots', 'Must-have shots'], ['must_people', 'Must-have people'], ['featured', 'Featured'],
  ['avoid', 'Avoid'], ['cultural', 'Cultural moments'], ['refs', 'Reference links'], ['music', 'Music'],
  ['brand', 'Brand notes'], ['editor_notes', 'Notes for the editor'],
] as const;
export type CopyField = typeof COPY_FIELDS[number][0];

/** "1) 2100 Legacy Dr 2) 6-9 PM" or one answer per line → one answer per line, numbers dropped. */
export function noteLines(notes: string | null | undefined): string[] {
  if (!notes) return [];
  return notes.split(/\n|\s(?=\d{1,2}[).]\s)/)
    .map((x) => x.replace(/^\s*(?:[-*•]|\d{1,2}[).])\s*/, '').trim())
    .filter((x) => x.length > 1)
    .slice(0, 40);
}

// First match wins. Plain words from the intake messages.
const GUESS: [RegExp, CopyField][] = [
  [/https?:\/\//i, 'refs'],
  [/lockbox|gate|code|access|agent on site|parking/i, 'access'],
  [/instagram|tiktok|youtube|posted|posting|\bIG\b/i, 'platforms'],
  [/cultural|prayer|nikah|mehndi|baraat|walima|maghrib|customs?/i, 'cultural'],
  [/avoid|don'?t|do not|no faces/i, 'avoid'],
  [/music|song|nasheed/i, 'music'],
  [/brand|logo|colou?rs?|fonts?/i, 'brand'],
  [/family|names|on camera|bride|groom|speaker|planner|who'?ll be/i, 'must_people'],
  [/services?|menu|feature|items?/i, 'featured'],
  [/shots?|moments?|must[- ]have/i, 'must_shots'],
  [/\d+\s+\w+.*\b(st|street|dr|drive|ave|avenue|rd|road|blvd|ln|lane|pkwy|way|ct|suite|tx)\b|venue|address/i, 'address'],
];

/** The field a line most likely belongs in. Notes for the editor when nothing matches. */
export function guessField(line: string): CopyField {
  return GUESS.find(([re]) => re.test(line))?.[1] ?? 'editor_notes';
}
