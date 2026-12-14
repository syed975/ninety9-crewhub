// Shoots. Crew: your shoots with RSVP, the shot list to tick, start / wrapped / give back.
// Owner and partner: every upcoming shoot with who holds it, their RSVP and the shot list
// to edit; owner rates crew on past shoots. Everyone: gear (who has what).
// With ?shoot=<id> in the address bar this tab shows that shoot's page instead (shoot.ts).
import { h } from '../lib/dom';
import { listTickets, releaseTicket, setTicketStatus, type Ticket } from '../lib/data';
import { listPeople } from '../lib/admin';
import { RSVPS, addShot, removeShot, reviews, rsvps, saveReview, setRsvp, shotChecks, shotList, tickShot, type Review, type ShotItem } from '../lib/crew';
import { gearSection } from './gear';
import { shootPageScreen } from './shoot';
import { openShoot, shootParam } from '../lib/shootlink';
import type { Ctx } from '../modules/types';
import { clockLine } from './clock';
import { centralToday, myClock } from '../lib/pay';
import { when } from './tickets';
import { ticketStatus } from '../lib/status';
import { emptyState } from './ui';
import { ask } from '../lib/ask';
import { savedSort, sortBy, sortMenu, type SortBy } from '../lib/sort';
import '../styles/upload.css';

type Refresh = (msg?: string) => void;

export async function shootsScreen(ctx: Ctx): Promise<HTMLElement> {
  const open = shootParam();
  if (open) return shootPageScreen(ctx, open);
  const { me, refresh } = ctx;
  const crew = me.role === 'crew';
  const shoots = (await listTickets()).filter((t) => t.part === 'shoot' && !t.is_test && (crew ? t.person_id === me.id : true));
  // Central date (shoot days are Dallas dates): after 6 PM the UTC date is already tomorrow.
  const upcoming = shoots.filter((t) => t.status !== 'done' && (!t.day || t.day >= centralToday()));
  const past = shoots.filter((t) => !upcoming.includes(t)).slice(-10).reverse();

  // Load the extras for the shoots on screen in one go.
  const ids = [...new Set(shoots.map((t) => t.shoot_id).filter((x): x is string => !!x))];
  const [answers, items, checks, people, revs, clock] = await Promise.all([
    rsvps(ids), shotList(ids), shotChecks(ids),
    crew ? Promise.resolve([]) : listPeople(),
    me.role === 'owner' ? reviews() : Promise.resolve([] as Review[]),
    crew ? myClock(me.id) : Promise.resolve(undefined),
  ]);
  const t0 = centralToday();
  const nameOf = (id: string | null) => (id === me.id ? 'You' : people.find((p) => p.id === id)?.name ?? 'No one yet');
  const act = async (fn: () => Promise<string | null>, ok: string) => { const err = await fn(); refresh(err ?? ok); };

  // RSVP chips for the person holding this shoot (crew answer their own; others see it).
  const rsvpRow = (t: Ticket) => {
    if (!t.shoot_id || !t.person_id) return null;
    const cur = answers.find((a) => a.shoot_id === t.shoot_id && a.person_id === t.person_id)?.answer;
    if (!crew) return h('div', { class: 'meta muted' }, 'RSVP: ' + (RSVPS.find(([k]) => k === cur)?.[1] ?? 'No answer'));
    return h('div', { class: 'actions mt8', role: 'group', 'aria-label': 'RSVP' }, ...RSVPS.map(([k, label]) =>
      h('button', { type: 'button', class: 'chip' + (k === cur ? ' on' : ''), 'aria-pressed': String(k === cur),
        onclick: (() => act(() => setRsvp(me.id, t.shoot_id!, k), 'RSVP: ' + label)) as EventListener }, label)));
  };

  // Shot list: crew tick, owner/partner add and remove items.
  const shotBox = (t: Ticket) => {
    if (!t.shoot_id) return null;
    const list = items.filter((i) => i.shoot_id === t.shoot_id);
    const tick = (i: ShotItem) => {
      const mine = checks.find((c) => c.item_id === i.id && c.person_id === (crew ? me.id : t.person_id));
      const box = h('input', { type: 'checkbox', 'aria-label': i.item }) as HTMLInputElement;
      box.checked = !!mine?.done;
      box.disabled = !crew;
      box.onchange = () => act(() => tickShot(me.id, i, box.checked, mine), box.checked ? 'Ticked.' : 'Unticked.');
      return h('label', { class: 'cbx' }, box, ' ', i.item,
        crew ? null : h('button', { type: 'button', class: 'btn small', 'aria-label': 'Remove ' + i.item,
          onclick: (async () => { if (await ask(`Remove "${i.item}" from the shot list?`, 'Remove')) act(() => removeShot(i.id), 'Removed.'); }) as EventListener }, 'Remove'));
    };
    const add = crew ? null : (() => {
      const input = h('input', { placeholder: 'Add a shot', 'aria-label': 'Add a shot' }) as HTMLInputElement;
      const btn = h('button', { type: 'button', class: 'btn small', onclick: (() => {
        if (input.value.trim()) void act(() => addShot(t.shoot_id!, input.value, list.length), 'Added.');
      }) as EventListener }, 'Add');
      return h('div', { class: 'actions mt8' }, input, btn);
    })();
    if (!list.length && crew) return null;
    return h('div', { class: 'mt10' }, h('div', { class: 'meta muted' }, `Shot list (${list.length})`),
      h('div', { class: 'stack' }, ...list.map(tick)), add);
  };

  const card = (t: Ticket, live: boolean) => h('div', { class: 'job' },
    t.shoot_id ? h('button', { type: 'button', class: 'title-btn', onclick: (() => openShoot(ctx, t.shoot_id!)) as EventListener }, t.title) : h('b', {}, t.title),
    h('div', { class: 'meta muted' }, when(t) + (t.place ? ' · ' + t.place : '') + ` · ${t.clients?.name ?? 'No client'}`),
    crew ? null : h('div', { class: 'meta muted' }, 'Crew: ' + nameOf(t.person_id)),
    t.note ? h('p', { class: 'muted' }, t.note) : null,
    live ? rsvpRow(t) : null,
    // Clock in on the shoot's day (0022). The timer keeps running if the app is closed.
    live && crew && t.day === t0 ? clockLine(me.id, t, clock, refresh) : null,
    live ? shotBox(t) : null,
    live && crew ? h('div', { class: 'actions mt10' },
      t.status === 'grabbed' ? h('button', { type: 'button', class: 'btn', onclick: (() => act(() => setTicketStatus(t.id, 'in_progress'), 'Marked started.')) as EventListener }, "I'm here") : null,
      h('button', { type: 'button', class: 'btn', onclick: (() => act(() => setTicketStatus(t.id, 'done'), 'Marked wrapped.')) as EventListener }, 'Wrapped'),
      h('button', { type: 'button', class: 'btn', onclick: (async () => { if (await ask('Give this shoot back?', 'Give back', 'Someone else can grab it.')) void act(() => releaseTicket(t.id), 'Given back.'); }) as EventListener }, 'Give back'),
    ) : null,
    !live && me.role === 'owner' ? reviewForm(t, revs, nameOf, refresh) : null,
    !live && me.role !== 'owner' ? h('span', { class: 'chip' }, t.status === 'done' ? ticketStatus(t.status) : 'Past') : null,
  );

  // Owner / partner: sort by client, date, status or person, kept on this device (0036).
  let by: SortBy = savedSort('schedule-list', 'date');
  const listBox = h('div', { class: 'list' });
  const draw = () => listBox.replaceChildren(...sortBy(upcoming, by, (t) => ({
    client: t.clients?.name ?? 'No client', date: t.day, status: t.status, person: t.person_id ? nameOf(t.person_id) : '',
  })).map((t) => card(t, true)));
  draw();
  return h('div', {},
    h('div', { class: 'section' }, h('h2', {}, crew ? 'Your shoots' : 'Shoots'),
      !crew && upcoming.length ? sortMenu('schedule-list', by, (b) => { by = b; draw(); }) : null,
      upcoming.length ? listBox
        : crew ? emptyState('No shoots booked.', ['Grab a job', () => ctx.go('jobs')]) : emptyState('No upcoming shoots.', ['Open jobs', () => ctx.go('jobs')])),
    h('div', { class: 'section' }, h('h3', {}, 'Past'),
      past.length ? h('div', { class: 'list' }, ...past.map((t) => card(t, false))) : h('p', { class: 'empty' }, 'No past shoots yet.')),
    await gearSection(me, refresh),
  );
}

// Owner: 1–5 and a note for the crew who held a past shoot. One review per crew per shoot.
function reviewForm(t: Ticket, revs: Review[], nameOf: (id: string | null) => string, refresh: Refresh): HTMLElement | null {
  if (!t.shoot_id || !t.person_id) return null;
  const existing = revs.find((r) => r.shoot_id === t.shoot_id && r.person_id === t.person_id);
  const stars = h('select', { 'aria-label': 'Rating' }, ...[5, 4, 3, 2, 1].map((n) => {
    const o = h('option', { value: String(n) }, `${n} / 5`) as HTMLOptionElement; o.selected = n === (existing?.stars ?? 5); return o;
  })) as HTMLSelectElement;
  const note = h('input', { placeholder: 'Note for ' + nameOf(t.person_id), value: existing?.note ?? '', 'aria-label': 'Review note' }) as HTMLInputElement;
  const save = h('button', { type: 'button', class: 'btn small', onclick: (async () => {
    const err = await saveReview(t.person_id!, t.shoot_id!, Number(stars.value), note.value, existing);
    refresh(err ?? 'Review saved.');
  }) as EventListener }, existing ? 'Update review' : 'Save review');
  return h('div', { class: 'mt10' }, h('div', { class: 'meta muted' }, 'Review for ' + nameOf(t.person_id)),
    h('div', { class: 'actions mt8' }, stars, note, save));
}
