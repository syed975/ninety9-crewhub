// Edits: your edit/design work in priority order. Change status, add the MEGA link.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { listTickets, myEdits, setTicketStatus, updateEdit, type Edit } from '../lib/data';
import { when } from './tickets';

const STATUSES = ['Not started', 'In progress', 'In review', 'Delivered'];

export async function editsScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const [edits, tickets] = await Promise.all([myEdits(me.id), listTickets()]);
  const open = edits.filter((e) => e.status !== 'Delivered');
  const done = edits.filter((e) => e.status === 'Delivered').slice(0, 10);
  const ticketOf = (e: Edit) => tickets.find((t) => t.id === e.ticket_id);

  const card = (e: Edit) => {
    const sel = h('select', { 'aria-label': 'Status' }, ...STATUSES.map((s) => {
      const o = h('option', { value: s }, s) as HTMLOptionElement; o.selected = s === e.status; return o;
    })) as HTMLSelectElement;
    sel.onchange = async () => {
      let err = await updateEdit(e.id, { status: sel.value });
      // Delivered closes the ticket too, so the dashboard and Notion see it as done.
      if (!err && sel.value === 'Delivered' && e.ticket_id) err = await setTicketStatus(e.ticket_id, 'done');
      refresh(err ?? `${e.project}: ${sel.value}`);
    };
    const link = h('input', { type: 'url', placeholder: 'MEGA link', value: e.mega_link ?? '', 'aria-label': 'MEGA link' }) as HTMLInputElement;
    link.onchange = async () => { const err = await updateEdit(e.id, { mega_link: link.value.trim() || null }); refresh(err ?? 'Link saved.'); };
    const t = ticketOf(e);
    return h('div', { class: 'job' },
      h('b', {}, e.project),
      h('div', { class: 'meta muted' }, [e.client_name, e.due ? when({ day: null, due: e.due, start_time: null, end_time: null }) : null].filter(Boolean).join(' · ')),
      e.note ? h('p', { class: 'muted' }, e.note) : null,
      t?.est_hours ? h('p', { class: 'muted' }, `About ${t.est_hours}h`) : null,
      h('div', { class: 'grid2', style: 'margin-top:8px' }, sel, link),
    );
  };

  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, me.role === 'crew' ? 'Your edits' : 'Edits'),
      open.length ? h('div', { class: 'list' }, ...open.map(card)) : h('p', { class: 'empty' }, 'No edits. Grab one from Hub.')),
    done.length ? h('div', { class: 'section' }, h('h3', {}, 'Delivered'),
      h('div', { class: 'list' }, ...done.map((e) => h('div', { class: 'row' }, h('div', { class: 'grow' }, e.project), h('span', { class: 'chip' }, 'Delivered'))))) : null,
  );
}
