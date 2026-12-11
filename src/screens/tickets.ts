// Open tickets, grouped into jobs (shoot + edit parts share a group) and then by client,
// the same way v1 showed them. Grab buttons: "Grab shoot + edit", "Shoot only", "Edit only".
import { h } from '../lib/dom';
import { grabTicket, isOpenNow, type Ticket } from '../lib/data';

const PART_ORDER = { shoot: 0, edit: 1, design: 2 } as const;

export function partLabel(t: Ticket): string {
  if (t.part === 'design') return 'Graphic design';
  if (t.part === 'edit') return t.kind && !/^edit/i.test(t.kind) ? t.kind : 'Editing';
  return t.kind ? t.kind + ' shoot' : 'Shoot';
}

export function when(t: Pick<Ticket, 'day' | 'due' | 'start_time' | 'end_time'>): string {
  const d = t.day || t.due;
  if (!d) return 'No date yet';
  const nice = new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const time = t.start_time ? ` · ${t.start_time}${t.end_time ? '–' + t.end_time : ''}` : '';
  return (t.day ? '' : 'Due ') + nice + time;
}

interface Job { parts: Ticket[]; lead: Ticket; client: string; title: string; sortKey: string }

export function jobs(list: Ticket[]): Job[] {
  const by = new Map<string, Ticket[]>();
  for (const t of list) by.set(t.group_id, [...(by.get(t.group_id) ?? []), t]);
  return [...by.values()].map((parts) => {
    parts.sort((a, b) => PART_ORDER[a.part] - PART_ORDER[b.part]);
    const lead = parts[0];
    return {
      parts, lead,
      client: lead.clients?.name || 'No client',
      title: lead.title.replace(/ [–-] edit$/i, ''),
      sortKey: lead.day || lead.due || '9999',
    };
  });
}

// Renders the open-ticket board. onDone is called after a grab so the caller can refresh.
// Past and undated jobs are left out (is_current, 0016); Zuhayr sees those on Command.
// openShoot (optional): tapping a job with a shoot opens its shoot page.
export function openTicketsView(all: Ticket[], onDone: (msg: string) => void, openShoot?: (shootId: string) => void): HTMLElement {
  const open = all.filter(isOpenNow);
  const wrap = h('div', { class: 'list' });
  if (!open.length) {
    wrap.append(h('p', { class: 'empty' }, 'No open tickets right now.'));
    return wrap;
  }
  // Group by client, then show each job card.
  const byClient = new Map<string, Job[]>();
  for (const j of jobs(open).sort((a, b) => a.sortKey.localeCompare(b.sortKey))) {
    byClient.set(j.client, [...(byClient.get(j.client) ?? []), j]);
  }
  for (const [client, list] of byClient) {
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
      type: 'button', class: withEdit || j.parts.length === 1 ? 'btn primary' : 'btn',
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
    h('div', { class: 'actions' }, ...buttons),
    msg,
  );
}
