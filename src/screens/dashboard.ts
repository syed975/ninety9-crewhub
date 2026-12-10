// Dashboard: owner (Zuhayr) and partner (Huzaifa). Counts, crew requests, who's active,
// and for the owner the ticket form and the test-ticket switch. No pay here.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { clientNames, closeNeed, crewList, listTickets, openNeeds, postJob, setShowTests, settings, today, type NewJob } from '../lib/data';

const SERVICES: [NewJob['service'], string][] = [
  ['video', 'Video shoot'], ['photo', 'Photo shoot'], ['both', 'Photo + video shoot'], ['design', 'Graphic design'], ['edit', 'Editing only'],
];

export async function dashboardScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const owner = me.role === 'owner';
  const [tickets, needs, crew, s, clients] = await Promise.all([
    listTickets(), openNeeds(), crewList(), owner ? settings() : Promise.resolve(null), owner ? clientNames() : Promise.resolve([]),
  ]);
  const real = tickets.filter((t) => !t.is_test);
  const open = real.filter((t) => t.status === 'open');
  const soon = open.filter((t) => t.part === 'shoot' && t.day && t.day <= addDays(today(), 3));
  const lateEdits = real.filter((t) => t.part !== 'shoot' && t.status !== 'done' && t.due && t.due < today());

  const root = h('div', {},
    h('h2', {}, owner ? 'Dashboard' : 'Creative dashboard'),
    h('div', { class: 'stats' },
      stat(open.length, 'open tickets'), stat(soon.length, 'shoots in 3 days, no crew'), stat(lateEdits.length, 'edits past due')),
  );

  // Crew requests
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Crew requests'),
    needs.length ? h('div', { class: 'list' }, ...needs.map((n) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body, h('div', { class: 'meta' }, n.people?.name ?? '')),
      h('button', { type: 'button', class: 'btn small', onclick: (async () => { const err = await closeNeed(n.id); refresh(err ?? 'Closed.'); }) as EventListener }, 'Done'),
    ))) : h('p', { class: 'empty' }, 'No open requests.')));

  // Who's active (last sign-in)
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Crew'),
    h('div', { class: 'list' }, ...crew.filter((c) => c.active).map((c) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, c.name), h('div', { class: 'meta' }, c.role)),
      h('span', { class: 'meta' }, c.last_seen_at ? 'Seen ' + new Date(c.last_seen_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Not signed in yet'))))));

  if (owner) {
    root.append(ticketForm(clients, refresh));
    const tog = h('input', { type: 'checkbox' }) as HTMLInputElement;
    tog.checked = Boolean(s?.show_test_tickets);
    tog.onchange = async () => { const err = await setShowTests(tog.checked); refresh(err ?? (tog.checked ? 'Test tickets visible to crew.' : 'Test tickets hidden.')); };
    root.append(h('div', { class: 'section' }, h('h3', {}, 'Testing'),
      h('label', { class: 'cbx' }, tog, 'Show test tickets to crew')));
  }
  return root;
}

const stat = (n: number, label: string) => h('div', { class: 'stat' }, h('b', {}, String(n)), h('span', {}, label));
function addDays(d: string, n: number): string { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); }

// Owner ticket form. A shoot with editing posts two parts (shoot + edit) so crew can grab
// the shoot, the edit, or both, exactly like v1.
function ticketForm(clients: string[], refresh: (msg?: string) => void): HTMLElement {
  const input = (type: string, ph: string, extra: Record<string, string> = {}) =>
    h('input', { type, placeholder: ph, 'aria-label': ph, ...extra }) as HTMLInputElement;
  const svc = h('select', { 'aria-label': 'Service' }, ...SERVICES.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const title = input('text', 'What is it (e.g. Sidra event)', { maxlength: '100' });
  const client = input('text', 'Client', { maxlength: '60', list: 'tk-clients' });
  const list = h('datalist', { id: 'tk-clients' }, ...clients.map((c) => h('option', { value: c })));
  const day = input('date', 'Shoot date'), start = input('text', 'Start (2 PM)', { maxlength: '12' }), end = input('text', 'End (4 PM)', { maxlength: '12' });
  const place = input('text', 'Where', { maxlength: '120' }), hours = input('number', 'Shoot hours', { min: '0', max: '24', step: '0.5' });
  const withEdit = h('input', { type: 'checkbox' }) as HTMLInputElement; withEdit.checked = true;
  const due = input('date', 'Due date'), editHours = input('number', 'Edit hours', { min: '0', max: '80', step: '0.5' });
  const note = input('text', 'What needs to be done', { maxlength: '240' });
  const isTest = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const msg = h('p', { class: 'msg' });

  const shootRow = h('div', { class: 'stack' }, day, h('div', { class: 'grid2' }, start, end), h('div', { class: 'grid2' }, place, hours));
  const editTog = h('label', { class: 'cbx' }, withEdit, 'Includes editing (posted as its own ticket)');
  const editRow = h('div', { class: 'grid2' }, due, editHours);
  const sync = () => {
    const shoot = ['video', 'photo', 'both'].includes(svc.value);
    shootRow.hidden = !shoot; editTog.hidden = !shoot; editRow.hidden = shoot && !withEdit.checked;
    editHours.placeholder = svc.value === 'design' ? 'Design hours' : 'Edit hours';
  };
  svc.onchange = () => { withEdit.checked = svc.value !== 'photo'; sync(); };
  withEdit.onchange = sync;
  sync();

  const post = h('button', { type: 'button', class: 'btn primary', onclick: (async (ev: Event) => {
    if (!title.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Give it a title.'; return; }
    if (!client.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Add the client so crew can find it.'; return; }
    (ev.currentTarget as HTMLButtonElement).disabled = true;
    const err = await postJob({
      service: svc.value as NewJob['service'], title: title.value.trim().slice(0, 100), client: client.value.trim(),
      note: note.value.trim(), day: day.value, start: start.value.trim(), end: end.value.trim(), place: place.value.trim(),
      hours: Number(hours.value) || 0, withEdit: withEdit.checked, due: due.value, editHours: Number(editHours.value) || 0,
      isTest: isTest.checked,
    });
    refresh(err ?? 'Ticket posted.');
  }) as EventListener }, 'Post ticket');

  return h('div', { class: 'section' }, h('h3', {}, 'New ticket'),
    h('div', { class: 'stack' }, svc, title, client, list, shootRow, editTog, editRow, note,
      h('label', { class: 'cbx' }, isTest, 'Test ticket (crew only see it when testing is on)'), post, msg));
}
