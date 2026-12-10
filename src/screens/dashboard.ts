// Command: Zuhayr's dashboard inside the app (the Command Center essentials, from CrewHub
// data). Today and the next 7 days of shoots, open tickets, crew requests, hours waiting for
// approval, pay owed, edits due, sync status, then the ticket form and the test switch.
// Sales and pipeline stay in the Command Center artifact for now (module "sales" is a stub).
// Owner only: pay owed is money, and RLS returns nothing to anyone else anyway.
import { h } from '../lib/dom';
import { cancelJob, clientNames, closeNeed, crewList, isOpenNow, listTickets, openNeeds, postJob, setShowTests, settings, today, type NewJob } from '../lib/data';
import { payLines, rateOn, rates } from '../lib/admin';
import { editQueue, shootsBetween, syncStatus } from '../lib/hub';
import type { Ctx } from '../modules/types';
import { dateTime, money, shortDate } from './fmt';
import { jobs, when } from './tickets';

const COMMAND_CENTER = 'https://claude.ai/artifact/BCvK8WB89UtpNvqJ9xCytZ';

const SERVICES: [NewJob['service'], string][] = [
  ['video', 'Video shoot'], ['photo', 'Photo shoot'], ['both', 'Photo + video shoot'], ['design', 'Graphic design'], ['edit', 'Editing only'],
];

export async function commandScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  if (me.role !== 'owner') return h('p', { class: 'empty' }, 'Command is Zuhayr\'s page.');
  const t0 = today(), t7 = addDays(t0, 7);
  const from = addDays(t0, -56); // pay lines: last 8 weeks, same as Pay
  const [tickets, needs, crew, s, clients, shoots, sync, lines, allRates, edits] = await Promise.all([
    listTickets(), openNeeds(), crewList(), settings(), clientNames(), shootsBetween(t0, t7), syncStatus(),
    payLines(from), rates(), editQueue(),
  ]);
  const real = tickets.filter((t) => !t.is_test);
  // Counts use current jobs only (0016 is_current, same rule as Slack). Past or undated open
  // jobs go in their own folded list below so Zuhayr can cancel them.
  const open = real.filter(isOpenNow);
  const past = jobs(real.filter((t) => t.status === 'open' && !isOpenNow(t)));
  const soon = open.filter((t) => t.part === 'shoot' && t.day && t.day <= addDays(t0, 3));
  const pending = lines.filter((l) => l.status === 'pending');
  const owed = lines.filter((l) => l.status === 'approved').reduce((sum, l) => sum + l.hours * (l.rate_at_time ?? rateOn(allRates, l.person_id, l.date) ?? 0), 0);
  const due = edits.filter((e) => e.due && e.due <= t7);
  const late = due.filter((e) => e.due! < t0);
  const nameOf = (id: string | null) => crew.find((c) => c.id === id)?.name.split(' ')[0] ?? null;

  const root = h('div', {},
    h('div', { class: 'row-line' }, h('h2', {}, 'Command'),
      h('a', { class: 'btn small', href: COMMAND_CENTER, target: '_blank', rel: 'noopener' }, 'Command Center')),
    h('div', { class: 'stats' },
      stat(shoots.filter((x) => x.day === t0 && x.status === 'scheduled').length, 'shoots today'),
      stat(shoots.filter((x) => x.status === 'scheduled').length, 'shoots, next 7 days'),
      stat(open.length, 'open tickets'),
      stat(needs.length, 'crew requests'),
      stat(pending.length, `hours entries to approve (${pending.reduce((a, l) => a + l.hours, 0)}h)`),
      h('div', { class: 'stat' }, h('b', {}, money(owed)), h('span', {}, 'pay owed (approved, not paid)')),
      stat(due.length, `edits due in 7 days${late.length ? `, ${late.length} late` : ''}`),
      stat(soon.length, 'shoots in 3 days, no crew'),
    ),
  );

  // Today and the next 7 days. Quoted = Tentative in Notion (crew don't see these).
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Next 7 days'),
    shoots.length ? h('div', { class: 'list' }, ...shoots.map((x) => {
      const held = real.filter((t) => t.shoot_id === x.id && t.part === 'shoot' && t.person_id).map((t) => nameOf(t.person_id)).filter(Boolean);
      return h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, x.title),
          h('div', { class: 'meta' }, [when({ day: x.day, due: null, start_time: x.start_time, end_time: null }), x.place, x.clients?.name].filter(Boolean).join(' · '))),
        h('span', { class: x.status === 'tentative' ? 'chip' : 'chip on' }, x.status === 'tentative' ? 'Quoted' : held.length ? held.join(', ') : 'Needs crew'));
    })) : h('p', { class: 'empty' }, 'No shoots in the next 7 days.')));

  // Past or undated open jobs: hidden from the Hub and the counts. Cancel marks the open parts
  // cancelled (never deletes); parts someone holds are left alone.
  if (past.length) {
    root.append(h('div', { class: 'section' },
      h('details', { class: 'fold' }, h('summary', {}, `Past or undated (${past.length})`),
        h('div', { class: 'list mt8' }, ...past.map((j) => h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('b', {}, j.title), h('div', { class: 'meta' }, `${j.client} · ${when(j.lead)}`)),
          h('button', { type: 'button', class: 'btn small', onclick: (async () => {
            if (!confirm(`Cancel ${j.title}?`)) return;
            refresh((await cancelJob(j.lead.group_id)) ?? `Cancelled: ${j.title}`);
          }) as EventListener }, 'Cancel')))))));
  }

  // Hours and pay: approve on the Pay tab.
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Hours and pay'),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, `${pending.length} ${pending.length === 1 ? 'entry' : 'entries'} waiting · ${money(owed)} approved, not paid`),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.go('pay')) as EventListener }, 'Open Pay'))));

  // Edits due
  if (due.length) {
    root.append(h('div', { class: 'section' }, h('h3', {}, 'Edits due'),
      h('div', { class: 'list' }, ...due.map((e) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('b', {}, e.project), h('div', { class: 'meta' }, [e.people?.name, e.status].filter(Boolean).join(' · '))),
        h('span', { class: e.due! < t0 ? 'chip on' : 'chip' }, (e.due! < t0 ? 'Late · ' : 'Due ') + shortDate(e.due!)))))));
  }

  // Crew requests (reply from Crew hub; Done here closes it)
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Crew requests'),
    needs.length ? h('div', { class: 'list' }, ...needs.map((n) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, n.kind), ' ', n.body, h('div', { class: 'meta' }, n.people?.name ?? '')),
      h('button', { type: 'button', class: 'btn small', onclick: (async () => { const err = await closeNeed(n.id); refresh(err ?? 'Closed.'); }) as EventListener }, 'Done'),
    ))) : h('p', { class: 'empty' }, 'No open requests.')));

  // Sync status: Notion, inbox, Slack (sync_state), and the latest errors (sync_log).
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Sync'),
    sync.state.length ? h('div', { class: 'list' }, ...sync.state.map((x) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, x.source), x.last_error ? h('div', { class: 'meta' }, 'Error: ' + x.last_error.slice(0, 160)) : null),
      h('span', { class: x.last_error ? 'chip on' : 'chip' }, x.last_synced ? dateTime(x.last_synced) : 'Never'))))
      : h('p', { class: 'empty' }, 'No sync has run yet.'),
    sync.errors.length ? h('div', { class: 'list mt8' }, ...sync.errors.map((e) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, e.source), h('div', { class: 'meta' }, (e.message ?? '').slice(0, 200))),
      h('span', { class: 'meta' }, dateTime(e.at))))) : null));

  // Who's active (last sign-in)
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Crew'),
    h('div', { class: 'list' }, ...crew.filter((c) => c.active).map((c) => h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, c.name), h('div', { class: 'meta' }, c.role)),
      h('span', { class: 'meta' }, c.last_seen_at ? 'Seen ' + new Date(c.last_seen_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Not signed in yet'))))));

  root.append(ticketForm(clients, refresh));
  const tog = h('input', { type: 'checkbox' }) as HTMLInputElement;
  tog.checked = Boolean(s?.show_test_tickets);
  tog.onchange = async () => { const err = await setShowTests(tog.checked); refresh(err ?? (tog.checked ? 'Test tickets visible to crew.' : 'Test tickets hidden.')); };
  root.append(h('div', { class: 'section' }, h('h3', {}, 'Testing'),
    h('label', { class: 'cbx' }, tog, 'Show test tickets to crew')));
  root.append(h('p', { class: 'meta muted' }, 'Sales and pipeline are in the Command Center for now.'));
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
