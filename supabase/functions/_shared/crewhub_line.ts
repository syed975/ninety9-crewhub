// F64: the "CrewHub" text line on a Shoots page (who has each part, hours logged; never dollars).
// Written by the sync's writeBack and, since F64, by the Tickets-screen write path (shoot_writes.ts)
// in the same Notion update. shoots.crewhub_note holds what the page shows now: what Slate last wrote,
// or what the sync last read from the page, so a line someone else changed (or one Slate's key line
// replaced) is written again instead of being skipped because Slate's last write matched.
import type { admin } from './db.ts';
import { crewhubSummary } from './mapping.ts';

type Db = ReturnType<typeof admin>;
const first = (name: string) => name.split(' ')[0];

/** Notion keeps 1,900 characters of the line (notion.ts richText). */
export const lineText = (s: string | null | undefined) => (s ?? '').trim().slice(0, 1900);

/** True when the page's line (what it shows now) isn't the summary from the shoot's tickets. */
export const lineNeedsWrite = (summary: string, current: string | null | undefined) => lineText(summary) !== lineText(current);

/** The summary line for one shoot from its tickets (not cancelled) and the hours logged on it. */
export async function crewhubLineFor(db: Db, shootId: string): Promise<string> {
  const { data: ts, error } = await db.from('tickets').select('id, part, status, people!person_id(name)').eq('shoot_id', shootId).neq('status', 'cancelled');
  if (error) throw new Error('tickets: ' + error.message);
  const ids = (ts ?? []).map((t) => t.id);
  // Hours logged against this shoot or any of its tickets. Hours only: never rates or pay.
  const hoursFilter = ids.length ? `shoot_id.eq.${shootId},ticket_id.in.(${ids.join(',')})` : `shoot_id.eq.${shootId}`;
  const { data: hrs } = await db.from('hours').select('hours').or(hoursFilter);
  const total = (hrs ?? []).reduce((a, h) => a + Number(h.hours), 0);
  // deno-lint-ignore no-explicit-any
  return crewhubSummary((ts ?? []).map((t: any) => ({ part: t.part, status: t.status, person: t.people?.name ? first(t.people.name) : null })), total);
}
