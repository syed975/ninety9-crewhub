// Open tickets, grouped into jobs (shoot + edit parts share a group) and then by client,
// the same way v1 showed them. Grab buttons: "Grab shoot + edit", "Shoot only", "Edit only".
// Clients A to Z ("No client" last), jobs by date inside each. Crew see private clients
// (Thumbtack etc.) as "Private clients" with the job type only, like Slack and the Hub board.
import { h } from '../lib/dom';
import { grabTicket, isOpenNow, type Ticket } from '../lib/data';
import { dayLong } from '../lib/when';
import { uploadSteps } from './upload';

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

interface Job { parts: Ticket[]; lead: Ticket; client: string; title: string; sortKey: string }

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

// Renders the open-ticket board. onDone is called after a grab so the caller can refresh.
// Past and undated jobs are left out (is_current, 0016); Zuhayr sees those on Command.
// openShoot (optional): tapping a job with a shoot opens its shoot page.
export function openTicketsView(all: Ticket[], onDone: (msg: string) => void, openShoot?: (shootId: string) => void, lead = false): HTMLElement {
  const open = all.filter(isOpenNow);
  const wrap = h('div', { class: 'list' });
  if (!open.length) {
    wrap.append(h('p', { class: 'empty' }, 'No open tickets right now.'));
    return wrap;
  }
  // Group by client, then show each job card.
  const groups = new Map<string, Job[]>();
  for (const j of jobs(open, lead).sort((a, b) => byClient(a, b) || a.sortKey.localeCompare(b.sortKey))) {
    groups.set(j.client, [...(groups.get(j.client) ?? []), j]);
  }
  for (const [client, list] of groups) {
    wrap.append(h('h3', {}, client));
    for (const j of list) wrap.append(jobCard(j, onDone, openShoot));
  }
  return wrap;
}

function jobCard(j: Job, onDone: (msg: string) => void, openShoot?: (shootId: string) => void): HTMLElement {
  const shoot = j.parts.find((p) => p.part === 'shoot');
  const edit = j.parts.find((p) => p.part !== 'shoot');
  const msg = h('p', { class: 'msg' });
  const grab = (t: Ticket, withEdit: boolean, label: string) =>
    h('button', {
      type: 'button', class: 'btn', // outline: a list has no one main action (F14)
      onclick: (async (ev: Event) => {
        const btn = ev.currentTarget as HTMLButtonElement; // currentTarget is null after the await
        btn.disabled = true;
        const err = await grabTicket(t.id, withEdit);
        // e.g. "Clashes with <shoot>": the server refuses a grab that overlaps one of my shoots (0032).
        if (err) { msg.className = 'msg err'; msg.textContent = err; btn.disabled = false; return; }
        onDone(`Got it: ${j.title}`);
      }) as EventListener,
    }, label);

  const buttons: HTMLElement[] = [];
  if (shoot && edit) {
    buttons.push(grab(shoot, true, 'Grab shoot + edit'), grab(shoot, false, 'Shoot only'), grab(edit, false, 'Edit only'));
  } else if (shoot) {
    buttons.push(grab(shoot, false, 'Grab shoot'));
  } else if (edit) {
    buttons.push(grab(edit, false, edit.part === 'design' ? 'Grab design' : 'Grab edit'));
  }

  const shootId = j.parts.find((p) => p.shoot_id)?.shoot_id;
  return h('div', { class: 'job' },
    shootId && openShoot
      ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(shootId)) as EventListener }, j.title)
      : h('b', {}, j.title),
    h('div', { class: 'meta muted' }, when(j.lead) + (j.lead.place ? ' · ' + j.lead.place : '')),
    h('ul', { class: 'parts' }, ...j.parts.map((p) =>
      h('li', {}, h('span', {}, partLabel(p)), h('small', { class: 'muted' }, p.est_hours ? `~${p.est_hours}h` : '')))),
    j.lead.note ? h('p', { class: 'muted' }, j.lead.note) : null,
    j.lead.is_test ? h('p', {}, h('span', { class: 'chip' }, 'Test ticket')) : null,
    // Where the files go once it's yours (0036): the steps for each part, folded.
    h('details', { class: 'up-how' }, h('summary', { class: 'linkbtn' }, 'How uploads work'),
      uploadSteps([...(shoot ? ['shoot' as const] : []), ...(edit ? ['edit' as const] : []), 'final'], j.title)),
    h('div', { class: 'actions' }, ...buttons),
    msg,
  );
}
