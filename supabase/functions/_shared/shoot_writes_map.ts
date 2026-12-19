// F62 (0074): a shoot as Slate has it → the Notion Shoots properties to write back. Pure (no network),
// tested in shoot_writes_map_test.ts. The runner is shoot_writes.ts.
//
// Why: the sync re-plans tickets from the Notion page (Notion wins for facts, mapping.ts), so a change
// made on the Tickets screen must land in Notion or the next sync undoes it. We write what Slate has
// NOW (not a diff), so a write that runs late still leaves Notion right.
//
// Written: title, Date (with start/end time when set), Location, Hours, Type, Stage, Crew, Editor.
// Never written: Notes and Price (they can hold prices), Client (Slate keeps the client it was given,
// shoots.client_locked), the CrewHub line (writeBack in sync.ts does that).
import { matchCrew, SHOOT_PROPS, type PersonLite } from './mapping.ts';
import { centralIso, plusHours, propValue, type Schema } from './sales_desk.ts';

export type ShootNow = {
  title: string; kind: string | null; day: string | null; start_time: string | null; end_time: string | null;
  place: string | null; est_hours: number; status: string; notion_crew: string[] | null;
};
export type PartNow = { part: string; status: string; person_id: string | null };

/** "2 PM" / "2:30 pm" / "14:30" → "14:30"; anything else → null. */
export function to24(t: string | null | undefined): string | null {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*$/i.exec(t ?? '');
  if (!m || (!m[2] && !m[3])) return null;
  let hh = Number(m[1]);
  if (hh > 23 || Number(m[2] ?? 0) > 59) return null;
  if (/^p/i.test(m[3] ?? '') && hh < 12) hh += 12;
  if (/^a/i.test(m[3] ?? '') && hh === 12) hh = 0;
  return `${String(hh).padStart(2, '0')}:${m[2] ?? '00'}`;
}

const first = (n: string) => n.split(' ')[0];

/** The Notion Crew tag for a person: an existing option that matches them, else notion_user, an alias, the first name. */
export function crewTag(p: PersonLite, options: string[], people: PersonLite[]): string {
  const hit = options.find((o) => matchCrew([o], people)[0]?.id === p.id);
  return hit ?? p.notion_user ?? p.notion_aliases?.[0] ?? first(p.name);
}

/**
 * Crew for Notion: names there that aren't CrewHub people are kept (they still count as crewed),
 * then one tag per person holding a live shoot part, in the order they hold them.
 */
export function crewTags(notionCrew: string[] | null, parts: PartNow[], people: PersonLite[], options: string[]): string[] {
  // A name of anyone on People (even someone turned off) is Slate's to manage; only outside names stay.
  const everyone = people.map((p) => ({ ...p, active: true }));
  const keep = (notionCrew ?? []).filter((n) => matchCrew([n], everyone).length === 0);
  const holders = parts.filter((t) => t.part === 'shoot' && t.person_id && ['grabbed', 'in_progress', 'done'].includes(t.status)).map((t) => t.person_id!);
  const out = [...keep];
  for (const id of [...new Set(holders)]) {
    const p = people.find((x) => x.id === id);
    if (p) out.push(crewTag(p, options, people));
  }
  return [...new Set(out)];
}

const STAGE: Record<string, string> = { scheduled: 'Scheduled', tentative: 'Tentative', cancelled: 'Cancelled' };

/** The properties to write. crew: the Crew names written (saved to shoots.notion_crew), null when not written. */
export function shootWriteProps(s: ShootNow, parts: PartNow[], people: PersonLite[], schema: Schema):
  { props: Record<string, unknown>; crew: string[] | null; skipped: string[] } {
  const P = SHOOT_PROPS;
  const props: Record<string, unknown> = {};
  const skipped: string[] = [];
  const set = (name: string, v: string | number | string[]) => {
    if (!schema[name]) { skipped.push(name); return; }
    if (v === '' && schema[name].type === 'rich_text') { props[name] = { rich_text: [] }; return; } // clear it
    const val = propValue(schema[name].type, v);
    if (val) props[name] = val; else skipped.push(name);
  };
  const titleName = Object.entries(schema).find(([, p]) => p.type === 'title')?.[0] ?? P.title;
  props[titleName] = { title: [{ type: 'text', text: { content: s.title.slice(0, 1900) } }] };

  if (schema[P.date]?.type === 'date') {
    const st = to24(s.start_time);
    if (!s.day) props[P.date] = { date: null };
    else if (!st) props[P.date] = { date: { start: s.day } };
    else {
      const start = centralIso(s.day, st);
      const et = to24(s.end_time);
      const end = et && et > st ? centralIso(s.day, et) : Number(s.est_hours) > 0 ? plusHours(start, Number(s.est_hours)) : null;
      props[P.date] = { date: end ? { start, end } : { start } };
    }
  }
  set(P.location, s.place ?? '');
  if (schema[P.hours]?.type === 'number') props[P.hours] = { number: Number(s.est_hours) || null };
  if (s.kind) set(P.type, s.kind);
  if (STAGE[s.status]) set(P.stage, STAGE[s.status]);

  // Crew: not on a Tentative shoot (the pencilled names there aren't tickets, mapping.ts).
  let crew: string[] | null = null;
  const crewProp = schema[P.crew] as { type: string; multi_select?: { options?: { name: string }[] } } | undefined;
  if (crewProp && s.status !== 'tentative') {
    const options = (crewProp.multi_select?.options ?? []).map((o) => o.name);
    crew = crewTags(s.notion_crew, parts, people, options);
    const val = propValue(crewProp.type, crew);
    if (val) props[P.crew] = val; else { skipped.push(P.crew); crew = null; }
  }

  // Editor: who holds the edit part; empty when it's open; left alone when there's no edit part.
  const edit = parts.find((t) => (t.part === 'edit' || t.part === 'design') && t.status !== 'cancelled');
  if (edit && schema[P.editor]) {
    const p = edit.person_id ? people.find((x) => x.id === edit.person_id) : null;
    set(P.editor, p ? first(p.name) : '');
  }
  return { props, crew, skipped };
}

// ---------------------------------------------------------------- one Notion page per shoot (finding 5)
// A new Shoots page carries a hidden key in its CrewHub line ("slate:<shoot id>") until the sync's
// writeBack replaces that line with the ticket summary. A retry (the notion_id save failed, or the
// function died after createPage) finds the page by that key instead of making a second one, and
// the sync (syncShootPage) links a page with the key to the Slate shoot instead of adding a twin.

/** The key written into the CrewHub line of a page Slate creates. */
export const slateKey = (shootId: string) => `slate:${shootId}`;

/** The Slate shoot id in a CrewHub line, or null. */
export function keyFromLine(line: string | null | undefined): string | null {
  const m = /\bslate:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(line ?? '');
  return m ? m[1].toLowerCase() : null;
}

/**
 * The Notion query filter that finds an earlier page for this shoot: by key when the CrewHub text
 * property exists, else by exact title + day (older schema). null: no safe way to look.
 */
export function findFilter(shootId: string, s: Pick<ShootNow, 'title' | 'day'>, schema: Schema): unknown | null {
  const P = SHOOT_PROPS;
  if (schema[P.crewhub]?.type === 'rich_text') return { property: P.crewhub, rich_text: { contains: slateKey(shootId) } };
  const titleName = Object.entries(schema).find(([, p]) => p.type === 'title')?.[0];
  if (!titleName || !s.day || schema[P.date]?.type !== 'date') return null;
  return { and: [{ property: titleName, title: { equals: s.title.slice(0, 1900) } }, { property: P.date, date: { equals: s.day } }] };
}

/**
 * The page id for this shoot: an earlier page found with findFilter, else a new one (with the key in
 * its CrewHub line). find/create are the Notion calls, passed in so this is tested without network.
 */
export async function pageOnce(shootId: string, s: Pick<ShootNow, 'title' | 'day'>, props: Record<string, unknown>, schema: Schema,
  find: (filter: unknown) => Promise<{ id: string }[]>, create: (props: Record<string, unknown>) => Promise<{ id: string }>,
): Promise<{ id: string; found: boolean }> {
  const filter = findFilter(shootId, s, schema);
  if (filter) {
    const hit = (await find(filter))[0];
    if (hit) return { id: hit.id, found: true };
  }
  const withKey = schema[SHOOT_PROPS.crewhub]?.type === 'rich_text'
    ? { ...props, [SHOOT_PROPS.crewhub]: { rich_text: [{ type: 'text', text: { content: `CrewHub · new from Slate · ${slateKey(shootId)}` } }] } }
    : props;
  return { id: (await create(withKey)).id, found: false };
}
