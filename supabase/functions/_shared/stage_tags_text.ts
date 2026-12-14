// F43 (0059) S6 Stage from tags, the pure parts: the tag list agents put in Leads Notes, the
// tags found in a Notes text (for leads_mirror.note_tags), and the Stage write itself with its
// "does the page still show the Stage we read" check. No network, so it's unit tested
// (stage_tags_text_test.ts). The Stage maths is in SQL (lead_stage_calc, 0059).
import { plain, type NotionPage } from './notion.ts';
import type { Schema } from './sales_desk.ts';

/** Keep in step with lead_last_tag() in 0059. Stage each tag means (Leads Stage description). */
export const TAGS: Record<string, number> = {
  'REPLIED': 6, 'INTERESTED': 7, 'CALL OWED': 8, 'CALL BOOKED': 9, 'PROPOSAL SENT': 10, 'AGREED': 11, 'NO REPLY': 5, 'LOST': 0,
};
const TAG_RE = /\[\s*(replied|interested|call\s+owed|call\s+booked|proposal\s+sent|agreed|no\s+reply|lost)\s*\]/gi;
export const STAGE = 'Stage';

/**
 * Every tag in the full Notes, in order, as "[REPLIED] [CALL OWED]" (the last 30, at most 400
 * characters), or null. The mirror keeps Notes cut at 4000 characters; this keeps the tail's tags.
 */
export function tagTrail(notes: string | null | undefined): string | null {
  const tags = [...String(notes ?? '').matchAll(TAG_RE)].map((m) => `[${m[1].toUpperCase().replace(/\s+/g, ' ')}]`);
  if (!tags.length) return null;
  let out = tags.slice(-30).join(' ');
  while (out.length > 400) out = out.slice(out.indexOf(' ') + 1);
  return out;
}

/** The last tag (by position), or null. Same answer as SQL lead_last_tag(). */
export function lastTag(notes: string | null | undefined): string | null {
  const t = tagTrail(notes);
  return t ? t.slice(t.lastIndexOf('[') + 1, -1) : null;
}

/** True when the page's Stage still is the one Slate read (null = empty). */
export function stageShows(page: NotionPage, from: number | null): boolean {
  return plain(page.properties[STAGE]) === (from == null ? '' : String(Number(from)));
}

/** The properties for a Stage write: only when Leads has a number Stage. */
export function stageProps(schema: Schema, to: number): Record<string, unknown> {
  if (!(schema[STAGE]?.type === 'number' && Number.isInteger(to) && to >= 0 && to <= 12)) return {};
  const props: Record<string, unknown> = { [STAGE]: { number: to } };
  // Zuhayr 12/12: Slate also keeps the Warm box, so the Lead stage keeper task can retire.
  // Stage 6+ (replied or better) is warm; Lost (0) is not; 1-5 leave Warm as it is.
  if (schema['Warm']?.type === 'checkbox') {
    if (to >= 6) props['Warm'] = { checkbox: true };
    else if (to === 0) props['Warm'] = { checkbox: false };
  }
  return props;
}
