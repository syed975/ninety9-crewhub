// Notion Shoots page → shoot facts → the tickets CrewHub should have for it.
// Pure functions (no network), so they're unit-tested in mapping_test.ts.
//
// SHOOT_PROPS is the one place to fix if a property in the Notion Shoots database is
// named differently. Missing properties are simply treated as empty.
import { dateRange, names, numberOf, plain, relationIds, type NotionPage } from './notion.ts';

export const SHOOT_PROPS = {
  title: 'Shoot',       // title
  date: 'Date',         // date (with or without time; end time optional)
  crew: 'Crew',         // people, multi-select or text: who is on it
  stage: 'Stage',       // status: Tentative, Scheduled, Filmed, Editing, Delivered, Cancelled
  location: 'Location', // text
  hours: 'Hours',       // number: shoot length
  type: 'Type',         // select: Video, Photo, Photo + video, Editing only, Design...
  client: 'Client',     // relation to Clients (we read client NAMES only)
  notes: 'Notes',       // text (not copied to crew: Notion notes can hold prices)
  editing: 'Editing',   // optional checkbox: overrides the "has editing" guess from Type
  editor: 'Editor',     // text: who edits it. A name here = the edit part is crewed (no open edit part)
  crewhub: 'CrewHub',   // text (added 12/10): CrewHub writes its status line here
  lead: 'Lead',         // relation to Leads (0051: shoot_leads, owner only; its Notes fill the brief panel)
} as const;

/**
 * Fallback for Notion crew tags that differ from the person's CrewHub name.
 * The real list is people.notion_aliases (0018, edited on People); this only covers
 * rows that don't have aliases filled in yet.
 */
export const CREW_ALIASES: Record<string, string> = { juvsionz: 'julian', syed: 'zuhayr' };

export const TZ = 'America/Chicago';

export type ShootFacts = {
  notionId: string;
  title: string;
  day: string | null;       // YYYY-MM-DD in Central time
  startTime: string | null; // "2 PM", like v1
  endTime: string | null;
  place: string | null;
  kind: string | null;
  hours: number;
  crewNames: string[];
  clientNotionIds: string[];
  leadNotionId: string | null; // first page in the Lead relation (0051)
  editing: boolean;
  editOnly: boolean;        // Type "Edit only": an edit part, no shoot part
  editorNames: string[];    // Notion Editor, as typed
  cancelled: boolean;
  done: boolean;
  tentative: boolean;       // Stage Tentative: quoted, not confirmed. Owner/partner only, no crew tickets.
  editedAt: string;
};

/** "2026-12-12T18:00:00.000-06:00" → { day: "2026-12-12", time: "6 PM" } in Central. */
export function centralParts(iso: string | null): { day: string | null; time: string | null } {
  if (!iso) return { day: null, time: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { day: iso, time: null }; // date only
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { day: null, time: null };
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true })
      .formatToParts(d).map((p) => [p.type, p.value]),
  );
  const minutes = parts.minute === '00' ? '' : `:${parts.minute}`;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}${minutes} ${parts.dayPeriod}` };
}

export function shootFacts(page: NotionPage, P = SHOOT_PROPS): ShootFacts {
  const p = page.properties;
  const { start, end } = dateRange(p[P.date]);
  const s = centralParts(start);
  const e = centralParts(end);
  const type = plain(p[P.type]) || null;
  const stage = plain(p[P.stage]);
  const editingProp = p[P.editing];
  const editing = editingProp?.type === 'checkbox'
    ? Boolean(editingProp.checkbox)
    : /video|edit|reel|design/i.test(type ?? '') && !/^photo$/i.test(type ?? '');
  return {
    notionId: page.id,
    title: plain(p[P.title]) || 'Untitled shoot',
    day: s.day,
    startTime: s.time,
    endTime: e.time,
    place: plain(p[P.location]) || null,
    kind: type,
    hours: numberOf(p[P.hours]) ?? 0,
    crewNames: names(p[P.crew]),
    clientNotionIds: relationIds(p[P.client]),
    leadNotionId: relationIds(p[P.lead])[0] ?? null,
    editing,
    editOnly: /^edit/i.test(type ?? ''),
    editorNames: plain(p[P.editor]).split(/[,&+\/]| and /i).map((x) => x.trim()).filter(Boolean),
    cancelled: Boolean(page.archived || page.in_trash) || /cancel|lost/i.test(stage),
    done: /done|deliver|complete|wrapped/i.test(stage),
    tentative: /tentative|quoted/i.test(stage),
    editedAt: page.last_edited_time,
  };
}

// ---------------------------------------------------------------- tickets plan

export type PersonLite = {
  id: string; name: string; notion_user: string | null; active: boolean;
  notion_aliases?: string[] | null; // 0018; optional so older rows/tests still type-check
};
export type ExistingTicket = {
  id: string; part: 'shoot' | 'edit' | 'design'; status: string; person_id: string | null;
  title: string; day: string | null; start_time: string | null; end_time: string | null; place: string | null;
  kind: string | null; est_hours: number;
};
export type TicketDraft = {
  part: 'shoot' | 'edit'; title: string; kind: string | null; day: string | null; due: string | null;
  start_time: string | null; end_time: string | null; place: string | null; est_hours: number;
  status: 'open' | 'grabbed'; person_id: string | null;
};
export type TicketPlan = {
  create: TicketDraft[];
  update: { id: string; fields: Record<string, unknown> }[];
  cancel: string[];        // ticket ids to mark cancelled (Notion said the shoot is off)
  assignedPeople: string[]; // people newly put on this shoot from Notion (for DMs)
};

/**
 * Match Notion crew tags to CrewHub people, case-insensitive. For each tag, in order:
 *   1. exact: full name, notion_user or any of notion_aliases
 *   2. first name
 *   3. the CREW_ALIASES fallback, then steps 1-2 again with the mapped name
 * Inactive people never match.
 */
export function matchCrew(crewNames: string[], people: PersonLite[]): PersonLite[] {
  const low = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
  const active = people.filter((p) => p.active);
  const find = (n: string) =>
    active.find((p) => low(p.name) === n || low(p.notion_user) === n || (p.notion_aliases ?? []).some((a) => low(a) === n)) ??
    active.find((p) => low(p.name.split(' ')[0]) === n.split(' ')[0]);
  const out: PersonLite[] = [];
  for (const raw of crewNames) {
    const n = low(raw);
    if (!n) continue;
    const hit = find(n) ?? (CREW_ALIASES[n] ? find(CREW_ALIASES[n]) : undefined);
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/**
 * What tickets should exist for this shoot. Rules (Rules.md "One master calendar"):
 *  - no crew in Notion → one OPEN shoot part (+ one open edit part if it has editing)
 *  - crew named in Notion who aren't CrewHub people yet → crewed: no open shoot part
 *  - crew in Notion    → one shoot part per crew member, already theirs; the edit part
 *                        (if any) stays open for anyone to grab
 *  - Notion wins for facts (date, time, place, title); the app wins for grabs and status:
 *    we never take a ticket away from someone who grabbed it in the app.
 *  - cancelled in Notion → cancel every ticket that isn't done.
 *  - Tentative in Notion (quoted, not confirmed) → no tickets (ticket restart, 12/24; before
 *    that quotes made open tickets). Open tickets left from before are cancelled; tickets
 *    someone already holds are kept. crew_ids holds any pencilled crew.
 *  - Editor named in Notion and a Slate person → the edit part is theirs (12/24). Named but not
 *    a Slate person yet → crewed: no open edit part.
 *  - Type "Edit only" → an edit part, no shoot part.
 *  - With today (YYYY-MM-DD Central): no NEW tickets at all for a shoot dated before today or
 *    with no date (12/24), so a full re-sync doesn't bring old work back. Tickets that exist are
 *    kept in step as always.
 *  - spots (F62, 0074: shoots.spots, set on the Tickets screen): the shoot needs exactly this many
 *    shoot parts. Crew named in Notion fill spots in order (names past the last spot are not given
 *    one); a Notion name that isn't a CrewHub person still takes a spot; the spots left are OPEN;
 *    open spots over the count are cancelled. A held spot is never taken away. null = the rules above.
 */
export function planTickets(f: ShootFacts, existing: ExistingTicket[], people: PersonLite[], today?: string, spots?: number | null): TicketPlan {
  const plan: TicketPlan = { create: [], update: [], cancel: [], assignedPeople: [] };
  const live = existing.filter((t) => t.status !== 'cancelled');

  if (f.cancelled) {
    plan.cancel = live.filter((t) => t.status !== 'done').map((t) => t.id);
    return plan;
  }
  if (f.tentative) {
    plan.cancel = live.filter((t) => t.status === 'open' && !t.person_id).map((t) => t.id);
    return plan;
  }

  const facts = { title: f.title, day: f.day, start_time: f.startTime, end_time: f.endTime, place: f.place, kind: f.kind };
  const editTitle = `${f.title} – edit`;

  // Shoot parts
  const crew = f.tentative || f.editOnly ? [] : matchCrew(f.crewNames, people);
  const shootParts = live.filter((t) => t.part === 'shoot');
  const openShoot = shootParts.filter((t) => t.status === 'open' && !t.person_id);
  if (spots && spots > 0 && !f.editOnly) {
    planSpots(spots, crew, f, facts, shootParts, openShoot, plan);
  } else if (crew.length) {
    for (const person of crew) {
      if (shootParts.some((t) => t.person_id === person.id)) continue; // already theirs
      const reuse = openShoot.shift();
      if (reuse) {
        // Assigned from Notion, so there's no grab to announce in #tickets.
        const now = new Date().toISOString();
        plan.update.push({ id: reuse.id, fields: { status: 'grabbed', person_id: person.id, grabbed_at: now, grab_announced_at: now } });
      } else {
        plan.create.push({ part: 'shoot', ...facts, due: null, est_hours: f.hours, status: 'grabbed', person_id: person.id });
      }
      plan.assignedPeople.push(person.id);
    }
  } else if (f.crewNames.length) {
    // Crew named in Notion but not (yet) a CrewHub person, e.g. before they sign in:
    // the shoot is crewed. No open shoot part; close one left from before.
    plan.cancel.push(...openShoot.map((t) => t.id));
  } else if (f.editOnly) {
    plan.cancel.push(...openShoot.map((t) => t.id)); // no shoot to crew
  } else if (!shootParts.length) {
    plan.create.push({ part: 'shoot', ...facts, due: null, est_hours: f.hours, status: 'open', person_id: null });
  }

  // Edit part
  const editParts = live.filter((t) => t.part === 'edit' || t.part === 'design');
  const editors = matchCrew(f.editorNames, people);
  if (editors.length) {
    // Editor named in Notion and a Slate person (12/24): the edit part is theirs.
    const editor = editors[0];
    const openEdit = editParts.filter((t) => t.status === 'open' && !t.person_id);
    if (!editParts.some((t) => t.person_id === editor.id)) {
      const now = new Date().toISOString();
      const reuse = openEdit.shift();
      if (reuse) plan.update.push({ id: reuse.id, fields: { status: 'grabbed', person_id: editor.id, grabbed_at: now, grab_announced_at: now } });
      else if (!editParts.some((t) => t.person_id)) {
        plan.create.push({ part: 'edit', ...facts, title: editTitle, kind: f.kind ? `${f.kind} editing` : 'Editing', due: null, est_hours: 0, status: 'grabbed', person_id: editor.id });
      }
    }
    plan.cancel.push(...openEdit.map((t) => t.id));
  } else if (f.editorNames.length) {
    plan.cancel.push(...editParts.filter((t) => t.status === 'open' && !t.person_id).map((t) => t.id));
  } else if ((f.editing || f.editOnly) && !editParts.length) {
    plan.create.push({ part: 'edit', ...facts, title: editTitle, kind: f.kind ? `${f.kind} editing` : 'Editing', due: null, est_hours: 0, status: 'open', person_id: null });
  }

  // Keep facts in sync on every ticket we already have (Notion wins for facts).
  for (const t of live) {
    if (plan.cancel.includes(t.id)) continue;
    const want: Record<string, unknown> = {
      title: t.part === 'shoot' ? f.title : editTitle,
      day: f.day, start_time: f.startTime, end_time: f.endTime, place: f.place,
    };
    if (t.part === 'shoot') want.est_hours = f.hours;
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(want)) {
      // deno-lint-ignore no-explicit-any
      if ((t as any)[k] !== v && !(k === 'est_hours' && Number((t as any)[k]) === Number(v))) fields[k] = v;
    }
    if (Object.keys(fields).length) {
      const existingUpdate = plan.update.find((u) => u.id === t.id);
      if (existingUpdate) Object.assign(existingUpdate.fields, fields);
      else plan.update.push({ id: t.id, fields });
    }
  }
  // 12/24 restart: tickets only for shoots dated today or later. Past or undated: none made.
  if (today && (!f.day || f.day < today)) plan.create = [];
  return plan;
}

/** planTickets with a spot count (F62). Mutates plan; see the rules above planTickets. */
function planSpots(spots: number, crew: PersonLite[], f: ShootFacts, facts: Record<string, unknown>, shootParts: ExistingTicket[],
  openShoot: ExistingTicket[], plan: TicketPlan): void {
  let held = shootParts.filter((t) => t.person_id).length;
  for (const person of crew) {
    if (shootParts.some((t) => t.person_id === person.id)) continue; // already theirs
    if (held >= spots) break; // every spot is taken
    const reuse = openShoot.shift();
    if (reuse) {
      const now = new Date().toISOString();
      plan.update.push({ id: reuse.id, fields: { status: 'grabbed', person_id: person.id, grabbed_at: now, grab_announced_at: now } });
    } else {
      plan.create.push({ part: 'shoot', ...facts, due: null, est_hours: f.hours, status: 'grabbed', person_id: person.id } as TicketDraft);
    }
    plan.assignedPeople.push(person.id);
    held++;
  }
  // Notion names that aren't CrewHub people yet still fill a spot.
  const outside = Math.max(0, f.crewNames.length - matchCrew(f.crewNames, crew).length);
  const wantOpen = Math.max(0, spots - held - outside);
  if (openShoot.length > wantOpen) plan.cancel.push(...openShoot.slice(wantOpen).map((t) => t.id));
  for (let i = openShoot.length; i < wantOpen; i++) {
    plan.create.push({ part: 'shoot', ...facts, due: null, est_hours: f.hours, status: 'open', person_id: null } as TicketDraft);
  }
}

/** The line written back to the Shoot page in Notion. Never contains dollars. */
export function crewhubSummary(
  tickets: { part: string; status: string; person: string | null }[],
  hoursLogged: number,
): string {
  if (!tickets.length) return 'CrewHub: no tickets';
  const label: Record<string, string> = { open: 'open', grabbed: 'taken', in_progress: 'in progress', done: 'done', cancelled: 'cancelled' };
  const parts = tickets.map((t) => `${t.part === 'shoot' ? 'Shoot' : t.part === 'design' ? 'Design' : 'Edit'}: ${t.person ? `${t.person} (${label[t.status] ?? t.status})` : label[t.status] ?? t.status}`);
  return `CrewHub · ${parts.join(' · ')}${hoursLogged ? ` · ${hoursLogged}h logged` : ''}`;
}

// ---------------------------------------------------------------- privacy + what goes to Slack

/** Shoots booked through a marketplace are private clients: crew see the job, not the person. */
export const PRIVATE_SOURCE = /\((?:thumbtack|craigslist|gigsalad|yelp|nextdoor|bark)\b/i;

/**
 * Title crew may see. Private: "Swapnil – event photos (Thumbtack SC)" → "Event photos".
 * Falls back to the shoot type ("Photo job") when there's no " – " part.
 */
export function publicTitle(title: string, isPrivate: boolean, kind: string | null = null): string {
  if (!isPrivate && !PRIVATE_SOURCE.test(title)) return title;
  const job = title.split(/\s[–—-]\s/).slice(1).join(' – ').replace(/\s*\(.*$/, '').trim();
  if (job) return job[0].toUpperCase() + job.slice(1);
  return kind ? `${kind} job` : 'Private job';
}

/**
 * Only jobs crew can act on go to #tickets: shoots dated today or later; edits with no due date or due today or later.
 * The app uses the same date rule in SQL: public.is_current(tickets) (0016), judged on a job's
 * open parts like slackSweep does. Change both together.
 */
export function postable(parts: { part: string; day: string | null; due: string | null }[], today: string): boolean {
  const shoot = parts.find((p) => p.part === 'shoot');
  if (shoot) return !!shoot.day && shoot.day >= today;
  return parts.every((p) => !p.due || p.due >= today);
}

/**
 * The #tickets posting rule (Zuhayr, 12/10). A job tied to a Notion shoot is posted only if
 * the shoot is booked (not Tentative/Cancelled/Done), dated today or later, and has NO crew
 * in Notion (a Notion Crew name counts even before that person signs in).
 * notion_crew is null until the shoot has been synced with this rule: unknown → don't post.
 * Jobs without a shoot (CrewHub Inbox tickets) keep the plain postable() rule.
 */
export function shouldPost(
  shoot: { status: string; notion_crew: string[] | null } | null,
  parts: { part: string; day: string | null; due: string | null }[],
  today: string,
): boolean {
  if (!parts.length || !postable(parts, today)) return false;
  if (!shoot) return true;
  return shoot.status === 'scheduled' && Array.isArray(shoot.notion_crew) && shoot.notion_crew.length === 0;
}

/**
 * Recurring series (e.g. Elevation sessions) get at most one #tickets post per week.
 * Key = title without dates/numbers + the Monday of the shoot's week.
 */
export function seriesKey(title: string, day: string | null): string | null {
  if (!day) return null;
  const name = title.replace(/ – edit$/, '').toLowerCase().replace(/[0-9]+/g, ' ').replace(/[^a-z]+/g, ' ').trim();
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
  return `${name}|${d.toISOString().slice(0, 10)}`;
}

// ---------------------------------------------------------------- client when the relation is empty

// Job words at the end of a title that aren't part of the client's name.
const JOB_WORDS = /\s+(event|events|shoot|session|photos?|photography|video|videos|production|proposal|wedding|portraits?|headshots?|maternity|family|party|promo|reel|highlight|interviews?|coverage|quote)$/i;

/**
 * Client for a Shoot page whose Client relation is empty (12/11: every upcoming page has it
 * empty). Read from the title, the way the team names pages:
 *   "Shaine – video production (Thumbtack SH)" → Shaine
 *   "Elevation event (Thu)"                   → Elevation
 *   "Justin L. proposal photos (Thumbtack)"    → Justin L.
 * key is stored in clients.notion_id ("title:<name>") so the same name maps to one client
 * row on every run and never clashes with a real Notion page id. null when nothing is left.
 */
export function clientFromTitle(title: string): { key: string; name: string } | null {
  const dash = title.split(/\s[–—-]\s/);
  let name = (dash.length > 1 ? dash[0] : title.replace(/\s*\(.*$/, '')).trim();
  if (dash.length === 1) {
    for (let i = 0; i < 4 && JOB_WORDS.test(name); i++) name = name.replace(JOB_WORDS, '').trim();
  }
  name = name.replace(/[,:;]+$/, '').trim();
  if (!name || /^untitled/i.test(name)) return null;
  return { key: 'title:' + name.toLowerCase().replace(/\s+/g, ' '), name };
}
