// Shoots: your grabbed shoot tickets, with start / done and give-back.
import { h } from '../lib/dom';
import type { Person } from '../lib/auth';
import { listTickets, releaseTicket, setTicketStatus, today, type Ticket } from '../lib/data';
import { when } from './tickets';

export async function shootsScreen(me: Person, refresh: (msg?: string) => void): Promise<HTMLElement> {
  const mine = (await listTickets()).filter((t) => t.person_id === me.id && t.part === 'shoot');
  const upcoming = mine.filter((t) => t.status !== 'done' && (!t.day || t.day >= today()));
  const past = mine.filter((t) => !upcoming.includes(t)).slice(-10).reverse();
  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, 'Your shoots'), list(upcoming, refresh, true)),
    h('div', { class: 'section' }, h('h3', {}, 'Past'), list(past, refresh, false)),
  );
}

function list(items: Ticket[], refresh: (msg?: string) => void, live: boolean): HTMLElement {
  if (!items.length) return h('p', { class: 'empty' }, live ? 'No shoots yet. Grab one from Hub.' : 'Nothing yet.');
  return h('div', { class: 'list' }, ...items.map((t) => {
    const act = async (fn: () => Promise<string | null>, ok: string) => { const err = await fn(); refresh(err ?? ok); };
    return h('div', { class: 'job' },
      h('b', {}, t.title),
      h('div', { class: 'meta muted' }, when(t) + (t.place ? ' · ' + t.place : '') + ` · ${t.clients?.name ?? 'No client'}`),
      t.note ? h('p', { class: 'muted' }, t.note) : null,
      live ? h('div', { class: 'actions', style: 'margin-top:10px' },
        t.status === 'grabbed' ? h('button', { type: 'button', class: 'btn', onclick: (() => act(() => setTicketStatus(t.id, 'in_progress'), 'Marked started.')) as EventListener }, "I'm here") : null,
        h('button', { type: 'button', class: 'btn primary', onclick: (() => act(() => setTicketStatus(t.id, 'done'), 'Marked wrapped.')) as EventListener }, 'Wrapped'),
        h('button', { type: 'button', class: 'btn', onclick: (() => { if (confirm('Give this shoot back so someone else can grab it?')) void act(() => releaseTicket(t.id), 'Given back.'); }) as EventListener }, 'Give back'),
      ) : h('span', { class: 'chip' }, t.status === 'done' ? 'Done' : 'Past'),
    );
  }));
}
