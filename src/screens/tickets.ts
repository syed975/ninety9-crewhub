// Open tickets in two separate rows (ticket restart, Zuhayr 12/24): Recording (shoot parts) and
// Editing (edit / design parts), each with its own count and empty line. Each card is one part
// with one Grab button; the old mixed "Grab shoot + edit" card is gone from the boards.
// Clients A to Z ("No client" last), jobs by date inside each. Crew see private clients
// (Thumbtack etc.) as "Private clients" with the job type only, like Slack and the Hub board.
import { h } from '../lib/dom';
import { grabTicket, isOpenNow, type Ticket } from '../lib/data';
import { centralAt, dayLong } from '../lib/when';
import { undoable } from '../lib/undo';
import '../styles/crewflow.css';
import { uploadSummary } from './upload';

const PART_ORDER = { shoot: 0, edit: 1, design: 2 } as const;

export function partLabel(t: Ticket): string {
  if (t.part === 'design') return 'Graphic design';
  if (t.part === 'edit') return t.kind && !/^edit/i.test(t.kind) ? t.kind : 'Editing';
  return t.kind ? t.kind + ' shoot' : 'Shoot';
}

export function when(t: Pick<Ticket, 'day' | 'due' | 'start_time' | 'end_time'>): string {
  const d = t.day || t.due;
  if (!d) return 'No date yet';
  const nice = dayLong(d);
  const time = t.start_time ? ` · ${t.start_time}${t.end_time ? '–' + t.end_time : ''}` : '';
  return (t.day ? '' : 'Due ') + nice + time;
}

export interface Job { parts: Ticket[]; lead: Ticket; client: string; title: string; sortKey: string }

export const NO_CLIENT = 'No client';
const PRIVATE_GROUP = 'Private clients';
// Same rule as publicTitle() in supabase/functions/_shared/mapping.ts (change both together).
const PRIVATE_SOURCE = /\((?:thumbtack|craigslist|gigsalad|yelp|nextdoor|bark)\b/i;
function publicTitle(title: string, kind: string | null): string {
  const job = title.split(/\s[–—-]\s/).slice(1).join(' – ').replace(/\s*\(.*$/, '').trim();
  if (job) return job[0].toUpperCase() + job.slice(1);
  return kind ? `${kind} job` : 'Private job';
}
const isPrivate = (t: Ticket) => Boolean(t.clients?.private) || PRIVATE_SOURCE.test(t.title);

/** Client groups A to Z, "No client" last. */
export function byClient<T extends { client: string }>(a: T, b: T): number {
  return Number(a.client === NO_CLIENT) - Number(b.client === NO_CLIENT) || a.client.localeCompare(b.client);
}

/** lead = owner/partner: real names. Crew: private clients hidden (job type only). */
export function jobs(list: Ticket[], lead = true): Job[] {
  const by = new Map<string, Ticket[]>();
  for (const t of list) by.set(t.group_id, [...(by.get(t.group_id) ?? []), t]);
  return [...by.values()].map((parts) => {
    parts.sort((a, b) => PART_ORDER[a.part] - PART_ORDER[b.part]);
    const lead0 = parts[0];
    const hide = !lead && isPrivate(lead0);
    return {
      parts, lead: lead0,
      client: hide ? PRIVATE_GROUP : lead0.clients?.name || NO_CLIENT,
      title: hide ? publicTitle(lead0.title.replace(/ [–-] edit$/i, ''), lead0.kind) : lead0.title.replace(/ [–-] edit$/i, ''),
      sortKey: lead0.day || lead0.due || '9999',
    };
  });
}

// Renders the open-job board (F27): by date, soonest first, with a day heading; each card puts
// what matters first (when, where, hours, client, notes). Grab is one tap with Undo (the call
// goes out when the Undo window closes, undo.ts). A shoot that overlaps one I hold shows the
// plain reason and no Grab button (the server refuses it anyway, 0032).
// Past and undated jobs are left out (is_current, 0016); Zuhayr sees those on Command.
// mine: my held tickets, for the clash check. openShoot (optional): tapping a job opens its shoot page.
// extra (optional): one more control under each card (Zuhayr's Assign ▾, 0052).
// only (optional): just that row, with no row heading (Jobs → To shoot / To edit are already split).
export type Row = 'shoot' | 'edit';
export function openTicketsView(all: Ticket[], onDone: (msg: string) => void, openShoot?: (shootId: string) => void, lead = false, mine: Ticket[] = [],
  extra?: (j: Job) => HTMLElement | null, only?: Row): HTMLElement {
  const open = all.filter(isOpenNow);
  const inRow = (r: Row) => open.filter((t) => (r === 'shoot' ? t.part === 'shoot' : t.part !== 'shoot'));
  if (only) return rowList(inRow(only), only, onDone, openShoot, lead, mine, extra);
  if (!open.length) return h('div', { class: 'list' }, h('p', { class: 'empty' }, 'No open tickets right now.'));
  return h('div', {}, ...(['shoot', 'edit'] as Row[]).map((r) => {
    const list = inRow(r);
    return h('section', { class: 'ticket-row', id: 'row-' + (r === 'shoot' ? 'recording' : 'editing') },
      h('h3', { class: 'jobs-h' }, r === 'shoot' ? 'Recording' : 'Editing', list.length ? h('span', { class: 'chip' }, String(list.length)) : null),
      rowList(list, r, onDone, openShoot, lead, mine, extra));
  }));
}

/** One row's cards by date, soonest first, with a day heading. */
function rowList(open: Ticket[], row: Row, onDone: (msg: string) => void, openShoot: ((shootId: string) => void) | undefined, lead: boolean,
  mine: Ticket[], extra?: (j: Job) => HTMLElement | null): HTMLElement {
  const wrap = h('div', { class: 'list' });
  if (!open.length) {
    wrap.append(h('p', { class: 'empty' }, row === 'shoot' ? 'No recording tickets open right now.' : 'No editing tickets open right now.'));
    return wrap;
  }
  let last = '';
  for (const j of jobs(open, lead).sort((a, b) => a.sortKey.localeCompare(b.sortKey) || byClient(a, b))) {
    const head = j.lead.day ? dayLong(j.lead.day) : j.lead.due ? 'Due ' + dayLong(j.lead.due) : 'No date yet';
    if (head !== last) { wrap.append(h('h3', {}, head)); last = head; }
    const card = jobCard(j, onDone, openShoot, clashFor(j, mine));
    const x = extra?.(j);
    if (x) card.append(x);
    wrap.append(card);
  }
  return wrap;
}

/** When a shoot runs, in ms: start to end, else start + est. hours (at least 1). null = untimed. */
export function span(day: string | null, start: string | null, end: string | null, est: number): [number, number] | null {
  if (!day) return null;
  const s = centralAt(day, start);
  if (s === null) return null;
  const e = centralAt(day, end);
  return [s, e !== null && e > s ? e : s + Math.max(est || 0, 1) * 3600e3];
}

/** The first shoot I hold that overlaps this job's shoot part, as "<title> at <time>". */
function clashFor(j: Job, mine: Ticket[]): string | null {
  const shoot = j.parts.find((p) => p.part === 'shoot');
  const w = shoot && span(shoot.day, shoot.start_time, shoot.end_time, shoot.est_hours);
  if (!shoot || !w) return null;
  for (const m of mine) {
    if (m.part !== 'shoot' || !['grabbed', 'in_progress'].includes(m.status) || m.shoot_id === shoot.shoot_id) continue;
    const x = span(m.day, m.start_time, m.end_time, m.est_hours);
    if (x && x[0] < w[1] && w[0] < x[1]) return `${m.title.replace(/ [–-] edit$/i, '')}${m.start_time ? ' at ' + m.start_time : ''}`;
  }
  return null;
}

function jobCard(j: Job, onDone: (msg: string) => void, openShoot?: (shootId: string) => void, clash: string | null = null): HTMLElement {
  const shoot = j.parts.find((p) => p.part === 'shoot');
  const edit = j.parts.find((p) => p.part !== 'shoot');
  const msg = h('p', { class: 'msg' });
  const grab = (t: Ticket, withEdit: boolean, label: string) =>
    h('button', {
      type: 'button', class: 'btn', // outline: a list has no one main action (F14)
      onclick: ((ev: Event) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        const card = btn.closest<HTMLElement>('.job')!;
        btn.disabled = true;
        undoable(`It's yours: ${j.title}`, {
          apply: () => { card.hidden = true; },
          revert: () => { card.hidden = false; btn.disabled = false; },
          // e.g. "Clashes with <shoot>" or "Someone grabbed that one first." puts the card back with the reason.
          commit: () => grabTicket(t.id, withEdit),
          after: (err) => { if (err) { msg.className = 'msg err'; msg.textContent = err; } else onDone(`Got it: ${j.title}`); },
        });
      }) as EventListener,
    }, label);

  // Cards hold one kind of part now (rows above), so one Grab button. A clash drops the shoot's.
  const buttons: HTMLElement[] = [];
  if (shoot) buttons.push(grab(shoot, false, 'Grab shoot'));
  else if (edit) buttons.push(grab(edit, false, edit.part === 'design' ? 'Grab design' : 'Grab edit'));
  const shown = clash && shoot ? [] : buttons;

  const lead0 = j.lead;
  const time = lead0.start_time ? `${lead0.start_time}${lead0.end_time ? '–' + lead0.end_time : ''}` : null;
  const hours = j.parts.map((p) => (p.est_hours ? `~${p.est_hours}h ${p.part === 'shoot' ? 'shoot' : p.part === 'design' ? 'design' : 'edit'}` : null)).filter(Boolean).join(' + ');
  const shootId = j.parts.find((p) => p.shoot_id)?.shoot_id;
  return h('div', { class: 'job' },
    shootId && openShoot
      ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(shootId)) as EventListener }, j.title)
      : h('b', {}, j.title),
    // The day is the heading above; the card leads with the time.
    lead0.day ? h('p', { class: 'oj-when' }, time ?? 'Time not set yet') : null,
    h('ul', { class: 'oj-facts' },
      lead0.place ? h('li', {}, lead0.place) : null,
      h('li', {}, [j.parts.map(partLabel).join(' + '), hours].filter(Boolean).join(' · ')),
      j.client !== NO_CLIENT ? h('li', {}, j.client) : null,
      lead0.note ? h('li', {}, 'Notes: ' + lead0.note) : null),
    lead0.is_test ? h('p', {}, h('span', { class: 'chip' }, 'Test ticket')) : null,
    clash ? h('p', { class: 'oj-clash' }, `Clashes with ${clash}. You can't be on both.`) : null,
    // Where the files go once it's yours (0037): Raw for footage, Delivery for finished work.
    h('details', { class: 'up-how' }, h('summary', { class: 'linkbtn' }, 'How uploads work'),
      uploadSummary(!!shoot, !!edit)),
    shown.length ? h('div', { class: 'actions' }, ...shown) : null,
    msg,
  );
}
