// Search: one box that finds shoots, jobs, edits, people and resources.
//
// No new tables or functions. It calls the same helpers the other tabs use, so it only
// ever finds what this person can already see (RLS and the shaping functions decide that;
// crew get private clients as job type only, no pay, no other people's contact details).
// Quotes and pay are left out on purpose: money stays on its own owner-only tabs.
//
// Everything loads once when the tab opens (each helper keeps an offline copy), then the
// box filters in the browser as you type. Tapping a result opens it where it lives.
import { h } from '../lib/dom';
import { listTickets, myEdits, type Ticket } from '../lib/data';
import { addDays, centralToday, longDay, partName, scheduleShoots } from '../lib/shoots';
import { openShoot } from '../lib/shootlink';
import { resources, teamCards } from '../lib/team';
import { plain } from '../lib/markdown';
import type { Ctx } from '../modules/types';
import { openResource } from './resources';

// Kept across redraws so a live update doesn't wipe what was typed.
let query = '';

interface Hit { kind: string; title: string; meta: string; text: string; open: () => void }

// Shoots from 90 days back to 180 days ahead: enough for "what was that shoot last month".
const BACK = 90, AHEAD = 180;
const MAX = 40; // results shown at once; type more to narrow

/** Every word typed must appear somewhere in the item (any order, any case). */
export function matches(text: string, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const t = text.toLowerCase();
  return words.length > 0 && words.every((w) => t.includes(w));
}

export async function searchScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me } = ctx;
  const today = centralToday();
  const [shoots, tickets, edits, cards, docs] = await Promise.all([
    scheduleShoots(addDays(today, -BACK), addDays(today, AHEAD)),
    listTickets(),
    myEdits(me.id),
    teamCards(),
    resources(),
  ]);

  // ------------------------------------------------------------ build the index
  const hits: Hit[] = [];
  const seenShoot = new Set<string>();
  for (const s of shoots ?? []) {
    seenShoot.add(s.shoot_id);
    hits.push({
      kind: 'Shoot', title: s.title,
      meta: [longDay(s.day), s.kind, s.place].filter(Boolean).join(' · '),
      text: [s.title, s.kind, s.place, s.day, ...s.crew.map((c) => c.name)].join(' '),
      open: () => openShoot(ctx, s.shoot_id, 'search'),
    });
  }
  // Jobs (tickets). A shoot part whose shoot is already listed above is skipped, so a
  // shoot doesn't show twice. Shoot parts open the shoot page; edits and design open Hub.
  for (const t of tickets) {
    if (t.part === 'shoot' && t.shoot_id && seenShoot.has(t.shoot_id)) continue;
    hits.push({
      kind: 'Job', title: t.title,
      meta: [partName(t.part, t.kind), t.clients?.name, t.day ? longDay(t.day) : null, jobStatus(t)].filter(Boolean).join(' · '),
      text: [t.title, t.part, t.kind, t.clients?.name, t.place, t.note, t.day].join(' '),
      open: () => (t.shoot_id ? openShoot(ctx, t.shoot_id, 'search') : ctx.go('hub')),
    });
  }
  for (const e of edits) {
    hits.push({
      kind: 'Edit', title: e.project,
      meta: [e.client_name, e.status, e.due ? 'due ' + longDay(e.due) : null].filter(Boolean).join(' · '),
      text: [e.project, e.client_name, e.note, e.status].join(' '),
      open: () => ctx.go('edits'),
    });
  }
  for (const c of cards ?? []) {
    hits.push({
      kind: 'Person', title: c.name,
      meta: [c.role_note, c.skills.slice(0, 3).join(', ')].filter(Boolean).join(' · '),
      text: [c.name, c.role_note, c.level, ...c.skills, ...c.gear].join(' '),
      open: () => ctx.openPerson(c.id),
    });
  }
  for (const r of docs ?? []) {
    hits.push({
      kind: 'Resource', title: r.title, meta: r.category,
      text: [r.title, r.category, plain(r.body)].join(' '),
      open: () => { openResource(r.id); ctx.go('resources'); },
    });
  }

  // ------------------------------------------------------------ draw
  const box = h('input', {
    type: 'search', placeholder: 'Shoots, jobs, edits, people, resources', 'aria-label': 'Search', value: query,
    autocomplete: 'off', enterkeyhint: 'search',
  }) as HTMLInputElement;
  const count = h('p', { class: 'meta muted', role: 'status', 'aria-live': 'polite' });
  const list = h('div', { class: 'list' });

  const draw = () => {
    const q = query.trim();
    if (!q) { count.textContent = ''; list.replaceChildren(h('p', { class: 'empty' }, 'Type a client, place, name or job.')); return; }
    const found = hits.filter((x) => matches(x.text, q));
    count.textContent = found.length > MAX ? `${MAX} of ${found.length}. Type more to narrow it down.` : found.length === 1 ? '1 result' : `${found.length} results`;
    list.replaceChildren(...(found.length
      ? found.slice(0, MAX).map((x) => h('button', { type: 'button', class: 'row tap', onclick: (() => x.open()) as EventListener },
        h('div', { class: 'grow' }, h('b', {}, x.title), h('div', { class: 'meta' }, x.kind + (x.meta ? ' · ' + x.meta : ''))),
        h('span', { class: 'chev-t', 'aria-hidden': 'true' }, '›')))
      : [h('p', { class: 'empty' }, 'Nothing matches.')]));
  };
  box.addEventListener('input', () => { query = box.value; draw(); });
  draw();
  // Put the cursor in the box when the tab opens (not on phones mid-scroll: only if nothing else has focus).
  queueMicrotask(() => { if (document.activeElement === document.body) box.focus(); });

  return h('div', {},
    h('h2', {}, 'Search'),
    box,
    count,
    h('div', { class: 'section mt10' }, list));
}

// Short status for a job row. Crew see "open" jobs they can grab and their own.
function jobStatus(t: Ticket): string {
  return t.status === 'open' ? 'open' : t.status === 'grabbed' || t.status === 'in_progress' ? 'taken' : t.status === 'done' ? 'done' : '';
}
